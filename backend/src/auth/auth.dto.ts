import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(256) password: string;
  @ApiPropertyOptional({ description: 'Hospital tenant code. Omit for platform (Super Admin) accounts.' })
  @IsOptional() @IsString() @MaxLength(64) tenantCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) deviceInfo?: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(256) refreshToken: string;
}

export class ForgotPasswordDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) tenantCode?: string;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(256) token: string;
  @ApiProperty() @IsString() @MaxLength(256) newPassword: string;
}
