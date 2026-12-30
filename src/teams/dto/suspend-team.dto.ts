import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class SuspendTeamDto {
  @IsNotEmpty()
  @IsString()
  reason: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  duration?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  adminName?: string;
}
