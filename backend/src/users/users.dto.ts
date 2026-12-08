import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { QueryBoolean } from '../common/query-transforms';
import { ROLES, type RoleName } from '../common/permissions';
import { PageQuery } from '../common/tenant-scope';

export class CreateUserDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) fullName: string;
  @ApiProperty() @IsString() @MinLength(12) @MaxLength(256) password: string;
  @ApiProperty({ enum: ROLES }) @IsIn(ROLES as readonly string[]) role: RoleName;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('all', { each: true }) facilityIds?: string[];
  @ApiPropertyOptional({ description: 'Required for platform-level (Super Admin) callers.' })
  @IsOptional() @IsUUID() tenantId?: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(120) fullName?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ enum: ROLES }) @IsOptional() @IsIn(ROLES as readonly string[]) role?: RoleName;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('all', { each: true }) facilityIds?: string[];
}

export class UserListQuery extends PageQuery {
  @IsOptional() @IsUUID() tenantId?: string;
  @ApiPropertyOptional({ description: 'Name or email contains.' }) @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional({ enum: ROLES }) @IsOptional() @IsIn(ROLES as readonly string[]) role?: RoleName;
  @ApiPropertyOptional() @IsOptional() @QueryBoolean() @IsBoolean() isActive?: boolean;
}
