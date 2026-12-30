import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class VerifyResultDto {
  @IsIn(['CONFIRMED', 'DISPUTED'])
  action: 'CONFIRMED' | 'DISPUTED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
