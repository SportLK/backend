import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail() @MaxLength(150) email: string;
  // bcrypt only reads the first 72 bytes of a password.
  @IsString() @MinLength(8) @MaxLength(72) password: string;
  @IsString() @MinLength(2) @MaxLength(100) displayName: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  /** Accepted for older app versions and ignored: every new account starts as a player. */
  @IsOptional() @IsString() role?: string;
}

export class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
}

export class RefreshDto {
  @IsString() refreshToken: string;
}

export class ForgotPasswordDto {
  @IsEmail() @MaxLength(150) email: string;
}

export class ResetPasswordDto {
  @IsString() @MaxLength(200) token: string;
  @IsString() @MinLength(8) @MaxLength(72) password: string;
}
