import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { QueryBoolean } from '../common/query-transforms';

export const HISTORY_KINDS = ['CONDITION', 'SURGERY', 'FAMILY', 'MEDICATION'] as const;
export const STATUSES = ['ACTIVE', 'RESOLVED', 'ENTERED_IN_ERROR'] as const;
export const CATEGORIES = ['FOOD', 'MEDICATION', 'ENVIRONMENT', 'BIOLOGIC'] as const;
export const SEVERITIES = ['MILD', 'MODERATE', 'SEVERE'] as const;
export const CRITICALITIES = ['LOW', 'HIGH', 'UNABLE_TO_ASSESS'] as const;
/** A SNOMED CT concept id is 6 to 18 digits. */
const SNOMED = /^\d{6,18}$/;

export class PractitionerDto {
  @ApiProperty({ example: 'MBBS, MD (Medicine)' }) @IsString() @MinLength(2) @MaxLength(200) qualification: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(40) registrationNumber: string;
  @ApiProperty({ example: 'Karnataka Medical Council' }) @IsString() @MinLength(2) @MaxLength(120) registrationCouncil: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) specialty?: string;
  @ApiPropertyOptional({ description: 'Healthcare Professionals Registry id, 14 digits.' })
  @IsOptional() @Matches(/^\d{14}$/, { message: 'hprId must be 14 digits' }) hprId?: string;
}

export class HistoryDto {
  @ApiProperty({ enum: HISTORY_KINDS }) @IsIn(HISTORY_KINDS as readonly string[]) kind: (typeof HISTORY_KINDS)[number];
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(300) description: string;
  @ApiPropertyOptional({ description: 'SNOMED CT concept id.' }) @IsOptional() @Matches(SNOMED, { message: 'code must be a SNOMED CT concept id' }) code?: string;
  @ApiPropertyOptional({ example: '2019' }) @IsOptional() @IsString() @MaxLength(40) onset?: string;
  @ApiPropertyOptional({ example: 'FATHER' }) @IsOptional() @IsString() @MaxLength(40) relationship?: string;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES as readonly string[]) status?: (typeof STATUSES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ description: 'Encounter in which this was recorded.' }) @IsOptional() @IsUUID() encounterId?: string;
}

export class AmendHistoryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(300) description?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(SNOMED, { message: 'code must be a SNOMED CT concept id' }) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) onset?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) relationship?: string;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES as readonly string[]) status?: (typeof STATUSES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class AllergyDto {
  @ApiProperty({ example: 'Penicillin' }) @IsString() @MinLength(2) @MaxLength(200) substance: string;
  @ApiPropertyOptional() @IsOptional() @Matches(SNOMED, { message: 'code must be a SNOMED CT concept id' }) code?: string;
  @ApiProperty({ enum: CATEGORIES }) @IsIn(CATEGORIES as readonly string[]) category: (typeof CATEGORIES)[number];
  @ApiPropertyOptional({ example: 'Hives' }) @IsOptional() @IsString() @MaxLength(300) reaction?: string;
  @ApiPropertyOptional({ enum: SEVERITIES }) @IsOptional() @IsIn(SEVERITIES as readonly string[]) severity?: (typeof SEVERITIES)[number];
  @ApiPropertyOptional({ enum: CRITICALITIES }) @IsOptional() @IsIn(CRITICALITIES as readonly string[]) criticality?: (typeof CRITICALITIES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() encounterId?: string;
}

export class AmendAllergyDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(200) substance?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(SNOMED, { message: 'code must be a SNOMED CT concept id' }) code?: string;
  @ApiPropertyOptional({ enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES as readonly string[]) category?: (typeof CATEGORIES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) reaction?: string;
  @ApiPropertyOptional({ enum: SEVERITIES }) @IsOptional() @IsIn(SEVERITIES as readonly string[]) severity?: (typeof SEVERITIES)[number];
  @ApiPropertyOptional({ enum: CRITICALITIES }) @IsOptional() @IsIn(CRITICALITIES as readonly string[]) criticality?: (typeof CRITICALITIES)[number];
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES as readonly string[]) status?: (typeof STATUSES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class ComplaintDto {
  @ApiProperty({ example: 'Fever' }) @IsString() @MinLength(2) @MaxLength(200) complaint: string;
  @ApiPropertyOptional({ example: '3 days' }) @IsOptional() @IsString() @MaxLength(60) duration?: string;
}

export class ConsultationDto {
  @ApiProperty({ type: [ComplaintDto] })
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ComplaintDto) chiefComplaints: ComplaintDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) symptoms?: string;
  @ApiPropertyOptional({ description: 'Physical examination findings.' }) @IsOptional() @IsString() @MaxLength(4000) examination?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) observations?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) treatmentPlan?: string;
  @ApiPropertyOptional({ description: 'Required once the encounter is completed: the change is an amendment.' })
  @IsOptional() @IsString() @MinLength(5) @MaxLength(300) reason?: string;
}

export class EmrQuery {
  @ApiPropertyOptional({ description: 'Include earlier versions and withdrawn entries.' }) @IsOptional() @QueryBoolean() includeHistory?: boolean;
}
