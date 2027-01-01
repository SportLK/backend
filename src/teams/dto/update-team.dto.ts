import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { IsMediaSource, MAX_IMAGE_SOURCE_LENGTH } from '../../common/validators';
import { TeamStatus } from '../../database/entities/team.entity';

export class UpdateTeamDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  teamName?: string;

  @IsOptional()
  @IsString()
  teamBio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  primaryLocationCity?: string;

  @IsOptional()
  @IsMediaSource()
  @MaxLength(MAX_IMAGE_SOURCE_LENGTH, { message: 'The logo is too large. Choose a smaller image' })
  logoUrl?: string;

  /** Suspension is an admin decision, so a manager can only activate or deactivate a team. */
  @IsOptional()
  @IsIn([TeamStatus.ACTIVE, TeamStatus.INACTIVE])
  status?: TeamStatus.ACTIVE | TeamStatus.INACTIVE;
}
