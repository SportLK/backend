import {
  IsOptional,
  IsString,
  IsObject,
  MaxLength,
} from 'class-validator';

export class UpdateScoreDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  homeTeamScoreDisplay?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  awayTeamScoreDisplay?: string;

  @IsOptional()
  @IsObject()
  detailedScorecardJson?: Record<string, any>;

  @IsOptional()
  @IsString()
  lastUpdatedByUserId?: string;
}
