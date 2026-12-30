<#
  SportLK backend -> Amazon ECS Express Mode (Fargate + HTTPS load balancer, no domain needed)

  First run:   .\deploy\deploy-ecs.ps1
  Redeploy:    .\deploy\deploy-ecs.ps1          (rebuilds, pushes, forces new deployment)
  SES email:   .\deploy\deploy-ecs.ps1 -VerifyEmail you@gmail.com   (one-time, sends a verification link)

  Requires: Docker Desktop running, AWS CLI logged in, deploy\ecs.env filled in (copy from ecs.env.example).
#>
param(
  [string]$Region = "ap-northeast-1",   # same region as the TiDB cluster (Tokyo) for low DB latency
  [string]$ServiceName = "sportlk-backend",
  [string]$Cluster = "default",
  [string]$RepoName = "sportlk-backend",
  [string]$VerifyEmail = "",
  [string]$ImageUri = ""
)

# "Continue" because Windows PowerShell 5.1 treats native stderr (docker/aws progress) as errors.
# Failures are detected via $LASTEXITCODE and thrown explicitly.
$ErrorActionPreference = "Continue"
$env:AWS_PAGER = ""
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Split-Path -Parent $Here

function Invoke-Aws {
  $ErrorActionPreference = "Continue"
  $out = & aws @args 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { throw "aws $($args -join ' ') failed:`n$($out -join "`n")" }
  return ($out -join "`n")
}
function Test-Aws {
  $ErrorActionPreference = "Continue"
  & aws @args 2>&1 | Out-Null
  return ($LASTEXITCODE -eq 0)
}
function Get-AwsText {
  $ErrorActionPreference = "Continue"
  $out = & aws @args 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $out) { return "" }
  return ("$out").Trim()
}

# ---------- optional: verify SES sender email ----------
if ($VerifyEmail) {
  Write-Host "==> Requesting SES verification for $VerifyEmail in $Region" -ForegroundColor Cyan
  if (Test-Aws sesv2 get-email-identity --email-identity $VerifyEmail --region $Region) {
    Invoke-Aws sesv2 get-email-identity --email-identity $VerifyEmail --region $Region --query "{Verified:VerifiedForSendingStatus}" --output table
  } else {
    Invoke-Aws sesv2 create-email-identity --email-identity $VerifyEmail --region $Region | Out-Null
    Write-Host "Check the inbox of $VerifyEmail and click the AWS verification link." -ForegroundColor Yellow
  }
  exit 0
}

$EnvFile = Join-Path $Here "ecs.env"
if (-not (Test-Path $EnvFile)) { throw "Missing $EnvFile. Copy deploy\ecs.env.example to deploy\ecs.env and fill it in." }

$Account = (Invoke-Aws sts get-caller-identity --query Account --output text).Trim()
$Registry = "$Account.dkr.ecr.$Region.amazonaws.com"
$Tag = Get-Date -Format "yyyyMMddHHmmss"
$Image = if ($ImageUri) { $ImageUri } else { "$Registry/${RepoName}:$Tag" }
Write-Host "==> Account $Account, region $Region, image $Image" -ForegroundColor Cyan

# ---------- 1 & 2. ECR repository + Build & push image ----------
if (-not $ImageUri) {
  if (-not (Test-Aws ecr describe-repositories --repository-names $RepoName --region $Region)) {
    Write-Host "==> Creating ECR repository $RepoName" -ForegroundColor Cyan
    Invoke-Aws ecr create-repository --repository-name $RepoName --region $Region --image-scanning-configuration scanOnPush=true | Out-Null
  }

  Write-Host "==> Building Docker image" -ForegroundColor Cyan
  docker build --platform linux/amd64 -t "${RepoName}:$Tag" $BackendDir
  if ($LASTEXITCODE -ne 0) { throw "docker build failed" }
  $pw = Invoke-Aws ecr get-login-password --region $Region
  $pw | docker login --username AWS --password-stdin $Registry
  if ($LASTEXITCODE -ne 0) { throw "docker login to ECR failed" }
  docker tag "${RepoName}:$Tag" $Image
  docker push $Image
  if ($LASTEXITCODE -ne 0) { throw "docker push failed" }
}

# ---------- 3. IAM roles ----------
$script:RoleCreated = $false
function Ensure-Role([string]$Name, [string]$TrustFile) {
  if (-not (Test-Aws iam get-role --role-name $Name)) {
    Write-Host "==> Creating IAM role $Name" -ForegroundColor Cyan
    Invoke-Aws iam create-role --role-name $Name --assume-role-policy-document "file://$TrustFile" | Out-Null
    $script:RoleCreated = $true
  }
  return (Invoke-Aws iam get-role --role-name $Name --query Role.Arn --output text).Trim()
}
$TasksTrust = Join-Path $Here "ecs-tasks-trust-policy.json"
$InfraTrust = Join-Path $Here "ecs-infra-trust-policy.json"
$SesPolicy  = Join-Path $Here "ses-send-policy.json"

$ExecRoleArn = Ensure-Role "sportlk-ecs-execution-role" $TasksTrust
Invoke-Aws iam attach-role-policy --role-name sportlk-ecs-execution-role --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy | Out-Null

$TaskRoleArn = Ensure-Role "sportlk-ecs-task-role" $TasksTrust
Invoke-Aws iam put-role-policy --role-name sportlk-ecs-task-role --policy-name sportlk-ses-send --policy-document "file://$SesPolicy" | Out-Null

$InfraRoleArn = Ensure-Role "sportlk-ecs-infrastructure-role" $InfraTrust
Invoke-Aws iam attach-role-policy --role-name sportlk-ecs-infrastructure-role --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSInfrastructureRoleforExpressGatewayServices | Out-Null
if ($script:RoleCreated) {
  Write-Host "==> Waiting 12s for new IAM roles to propagate..." -ForegroundColor Cyan
  Start-Sleep -Seconds 12
}

# ---------- 4. Environment variables from deploy\ecs.env ----------
$envList = @()
foreach ($line in Get-Content $EnvFile) {
  $t = $line.Trim()
  if (-not $t -or $t.StartsWith("#") -or -not $t.Contains("=")) { continue }
  $i = $t.IndexOf("=")
  $k = $t.Substring(0, $i).Trim()
  $v = $t.Substring($i + 1).Trim().Trim('"')
  if ($v -eq "") { continue }
  $envList += @{ name = $k; value = $v }
}

# ---------- 5. Create or update the Express service ----------
$activeCluster = Get-AwsText ecs describe-clusters --clusters $Cluster --region $Region --query "clusters[?status=='ACTIVE'] | [0].clusterName" --output text
if (-not $activeCluster -or $activeCluster -eq "None") {
  Write-Host "==> Creating ECS cluster $Cluster" -ForegroundColor Cyan
  Invoke-Aws ecs create-cluster --cluster-name $Cluster --region $Region | Out-Null
}

$existing = Get-AwsText ecs describe-services --cluster $Cluster --services $ServiceName --region $Region --query "services[?status=='ACTIVE'] | [0].serviceArn" --output text
$container = @{
  image = $Image
  containerPort = 3000
  environment = $envList
}

$tmp = Join-Path $env:TEMP "sportlk-express-$Tag.json"
if (-not $existing -or $existing -eq "None") {
  Write-Host "==> Creating ECS Express service $ServiceName (takes ~5-10 min)" -ForegroundColor Cyan
  $req = @{
    serviceName          = $ServiceName
    cluster              = $Cluster
    executionRoleArn     = $ExecRoleArn
    infrastructureRoleArn = $InfraRoleArn
    taskRoleArn          = $TaskRoleArn
    healthCheckPath      = "/api/v1/health"
    primaryContainer     = $container
    cpu                  = "512"
    memory               = "1024"
    scalingTarget        = @{ minTaskCount = 1; maxTaskCount = 2; autoScalingMetric = "AVERAGE_CPU"; autoScalingTargetValue = 70 }
  }
  $req | ConvertTo-Json -Depth 10 | Set-Content -Path $tmp -Encoding ascii
  Invoke-Aws ecs create-express-gateway-service --cli-input-json "file://$tmp" --region $Region | Out-Null
} else {
  Write-Host "==> Updating ECS Express service $ServiceName with new image" -ForegroundColor Cyan
  $req = @{
    serviceArn       = $existing
    executionRoleArn = $ExecRoleArn
    taskRoleArn      = $TaskRoleArn
    healthCheckPath  = "/api/v1/health"
    primaryContainer = $container
  }
  $req | ConvertTo-Json -Depth 10 | Set-Content -Path $tmp -Encoding ascii
  Invoke-Aws ecs update-express-gateway-service --cli-input-json "file://$tmp" --region $Region | Out-Null
}
Remove-Item $tmp -ErrorAction SilentlyContinue

# ---------- 6. Show the public HTTPS URL ----------
Start-Sleep -Seconds 15
$svcArn = Get-AwsText ecs describe-services --cluster $Cluster --services $ServiceName --region $Region --query "services[0].serviceArn" --output text
Write-Host "==> Service: $svcArn" -ForegroundColor Green
& aws ecs describe-express-gateway-service --service-arn $svcArn --region $Region --query "service.activeConfigurations[0].ingressPaths" --output table
Write-Host ""
Write-Host "Your API base URL = https://<endpoint above>/api/v1" -ForegroundColor Green
Write-Host "Health check     = https://<endpoint above>/api/v1/health" -ForegroundColor Green
Write-Host "Also visible in: ECS console -> Clusters -> $Cluster -> Services -> $ServiceName" -ForegroundColor Green
