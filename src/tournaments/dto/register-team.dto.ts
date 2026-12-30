import { IsMediaSource } from '../../common/validators';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class RegisterTeamDto {
  @IsNotEmpty()
  @IsString()
  teamId: string;

  @IsOptional()
  @IsMediaSource({ pdf: true })
  receiptImageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  paymentReference?: string;
}

