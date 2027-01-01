import { IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsMediaSource, MAX_IMAGE_SOURCE_LENGTH } from '../../common/validators';
import { SportType } from '../../database/entities/user-sports-interest.entity';

export class CreateTeamDto {
  @IsNotEmpty()
  @IsString()
  managerId: string;

  @IsNotEmpty()
  @IsString()
  @MaxLength(100)
  teamName: string;

  @IsNotEmpty()
  @IsEnum(SportType)
  sportType: SportType;

  @IsOptional()
  @IsMediaSource()
  @MaxLength(MAX_IMAGE_SOURCE_LENGTH, { message: 'The logo is too large. Choose a smaller image' })
  logoUrl?: string;

  @IsOptional()
  @IsString()
  teamBio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  primaryLocationCity?: string;
}
