import { IsBoolean, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class GenerateBracketDto {
  @IsOptional()
  @IsString()
  venueId?: string;

  @IsOptional()
  @IsBoolean()
  seedRandomly?: boolean = true;

  @IsOptional()
  @IsInt()
  @Min(15)
  @Max(1440)
  matchIntervalMinutes?: number = 90;
}

