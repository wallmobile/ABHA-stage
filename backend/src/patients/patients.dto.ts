import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../common/tenant-scope';

export const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'] as const;
const DOB = /^\d{4}-\d{2}-\d{2}$/;
const PHONE = /^\+?[0-9]{7,15}$/;

export class CreatePatientDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) fullName: string;
  @ApiProperty({ example: '1990-04-23' }) @Matches(DOB, { message: 'dateOfBirth must be YYYY-MM-DD' }) dateOfBirth: string;
  @ApiProperty({ enum: GENDERS }) @IsIn(GENDERS as readonly string[]) gender: (typeof GENDERS)[number];
  @ApiProperty({ example: '+919800000000' }) @Matches(PHONE, { message: 'phone must be 7-15 digits, optional leading +' }) phone: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional({ description: 'Facility where the patient is registered.' }) @IsOptional() @IsUUID() facilityId?: string;
  @ApiPropertyOptional({ description: 'Set true after the user has reviewed duplicate warnings.' })
  @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
}

export class UpdatePatientDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(120) fullName?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(DOB, { message: 'dateOfBirth must be YYYY-MM-DD' }) dateOfBirth?: string;
  @ApiPropertyOptional({ enum: GENDERS }) @IsOptional() @IsIn(GENDERS as readonly string[]) gender?: (typeof GENDERS)[number];
  @ApiPropertyOptional() @IsOptional() @Matches(PHONE, { message: 'phone must be 7-15 digits, optional leading +' }) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
}

export class PatientSearchQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'UHID, phone prefix, or part of the name.' })
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}
