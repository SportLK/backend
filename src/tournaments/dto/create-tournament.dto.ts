import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  Max,
  MinLength,
  MaxLength,
} from 'class-validator';
import { IsCalendarDate, IsMediaSource } from '../../common/validators';
import { SportType } from '../../database/entities/user-sports-interest.entity';
import { TournamentFormat } from '../../database/entities/tournament.entity';

export class CreateTournamentDto {
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  tournamentName: string;

  @IsEnum(SportType)
  sportType: SportType;

  @IsOptional()
  @IsEnum(TournamentFormat)
  tournamentFormat?: TournamentFormat = TournamentFormat.KNOCKOUT_SINGLE;

  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(64)
  maxParticipatingTeams?: number = 16;

  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(64)
  minParticipatingTeams?: number = 2;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99999999)
  registrationFee?: number = 0;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  prizePool?: string;

  @IsCalendarDate()
  startDate: string;

  @IsCalendarDate()
  endDate: string;

  @IsOptional()
  @IsCalendarDate()
  registrationDeadline?: string;

  @IsOptional()
  @IsString()
  venueId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  rules?: string;

  @IsOptional()
  @IsMediaSource()
  bannerImageUrl?: string;
}

