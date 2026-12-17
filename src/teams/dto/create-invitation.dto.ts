import { IsEmail, IsOptional, IsString, ValidateIf } from 'class-validator';

export class CreateInvitationDto {
  @ValidateIf((dto: CreateInvitationDto) => !dto.email)
  @IsString()
  invitedUserId?: string;

  @ValidateIf((dto: CreateInvitationDto) => !dto.invitedUserId)
  @IsEmail({}, { message: 'Please enter a valid player email address' })
  email?: string;

  @IsOptional()
  @IsString()
  message?: string;
}
