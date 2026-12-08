import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

export const HOSPITAL_TYPES = ['CLINIC', 'HOSPITAL', 'NURSING_HOME', 'DIAGNOSTIC'] as const;
export type HospitalTypeName = (typeof HOSPITAL_TYPES)[number];
import { PageQuery } from '../common/tenant-scope';

export class InitialAdminDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) fullName: string;
  @ApiProperty() @IsString() @MinLength(12) @MaxLength(256) password: string;
}

/** Organisation profile. Every field is optional; blank strings clear a value on update. */
export class TenantProfileDto {
  @ApiPropertyOptional({ enum: HOSPITAL_TYPES }) @IsOptional() @IsIn(HOSPITAL_TYPES as readonly string[]) type?: HospitalTypeName;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) registrationNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional({ example: '+919800000000' })
  @IsOptional() @Matches(/^(\+?[0-9]{7,15})?$/,{ message: 'phone must be 7-15 digits, optional leading +' }) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) state?: string;
  @ApiPropertyOptional({ description: '6-digit Indian PIN code' })
  @IsOptional() @Matches(/^([1-9][0-9]{5})?$/, { message: 'pincode must be a 6-digit PIN code' }) pincode?: string;
}

export class UpdateTenantDto extends TenantProfileDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?: string;
}

export class CreateTenantDto extends TenantProfileDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(160) name: string;
  @ApiProperty({ description: 'Lowercase letters, digits and hyphens; used at login.' })
  @IsString() @Matches(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/) code: string;
  @ApiProperty({ type: InitialAdminDto }) @ValidateNested() @Type(() => InitialAdminDto) admin: InitialAdminDto;
}

export class UpdateTenantStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] }) @IsIn(['ACTIVE', 'SUSPENDED']) status: 'ACTIVE' | 'SUSPENDED';
}

export class TenantListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Name or code contains.' }) @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional({ enum: ['ACTIVE', 'SUSPENDED'] }) @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED']) status?: 'ACTIVE' | 'SUSPENDED';
}
