import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

export const MEDICATION_ROUTES = [
  'ORAL', 'SUBLINGUAL', 'TOPICAL', 'INHALATION', 'NASAL', 'OPHTHALMIC', 'OTIC', 'RECTAL', 'VAGINAL', 'TRANSDERMAL',
  'INTRAVENOUS', 'INTRAMUSCULAR', 'SUBCUTANEOUS', 'OTHER',
] as const;
export const DOSE_TIMINGS = ['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'AS_NEEDED'] as const;

export class StartEncounterDto {
  @ApiProperty() @IsUUID() appointmentId: string;
  @ApiPropertyOptional({ description: 'A department of the appointment\'s facility.' }) @IsOptional() @IsUUID() departmentId?: string;
}

export class RecordVitalsDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(40) @Max(300) systolic?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(20) @Max(200) diastolic?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(20) @Max(300) pulse?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(4) @Max(80) respiratoryRate?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(30) @Max(100) spo2?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(25) @Max(45) temperatureC?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0.3) @Max(500) weightKg?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(20) @Max(260) heightCm?: number;
}

export class VoidVitalDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class CreateNoteDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(5000) text: string;
}

export class AmendNoteDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(5000) text: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export const CODING_SYSTEMS = ['ICD10', 'SNOMED_CT', 'OTHER'] as const;
export type CodingSystemName = (typeof CODING_SYSTEMS)[number];

export class CreateDiagnosisDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(300) description: string;
  @ApiPropertyOptional({ example: 'J06.9' }) @IsOptional() @Matches(/^[A-Z][0-9A-Z.]{1,9}$/, { message: 'code must look like an ICD-10 code' }) code?: string;
  @ApiPropertyOptional({ enum: CODING_SYSTEMS, description: 'Terminology the code comes from. Not checked against a terminology server.' })
  @IsOptional() @IsIn(CODING_SYSTEMS as readonly string[]) codingSystem?: CodingSystemName;
  @ApiProperty({ enum: ['PRIMARY', 'SECONDARY'] }) @IsIn(['PRIMARY', 'SECONDARY']) type: 'PRIMARY' | 'SECONDARY';
}

export class AmendDiagnosisDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(300) description?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Z][0-9A-Z.]{1,9}$/) code?: string;
  @ApiPropertyOptional({ enum: CODING_SYSTEMS }) @IsOptional() @IsIn(CODING_SYSTEMS as readonly string[]) codingSystem?: CodingSystemName;
  @ApiPropertyOptional({ enum: ['PRIMARY', 'SECONDARY'] }) @IsOptional() @IsIn(['PRIMARY', 'SECONDARY']) type?: 'PRIMARY' | 'SECONDARY';
  @ApiPropertyOptional({ description: 'Withdraw the diagnosis as recorded in error.' }) @IsOptional() @IsBoolean() enteredInError?: boolean;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class PrescriptionItemDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) medicineName: string;
  @ApiPropertyOptional({ description: 'Catalogue item, when prescribing a stocked medicine.' }) @IsOptional() @IsUUID() inventoryItemId?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) dose: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) frequency: string;
  @ApiProperty() @IsInt() @Min(1) @Max(365) durationDays: number;
  @ApiProperty() @IsInt() @Min(1) @Max(1000) quantity: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) instructions?: string;
  @ApiPropertyOptional({ enum: MEDICATION_ROUTES }) @IsOptional() @IsIn(MEDICATION_ROUTES) route?: (typeof MEDICATION_ROUTES)[number];
  @ApiPropertyOptional({ enum: DOSE_TIMINGS }) @IsOptional() @IsIn(DOSE_TIMINGS) timing?: (typeof DOSE_TIMINGS)[number];
}

export class DraftPrescriptionDto {
  @ApiProperty({ type: [PrescriptionItemDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PrescriptionItemDto)
  items: PrescriptionItemDto[];
  @ApiPropertyOptional({ description: 'General advice to the patient.' }) @IsOptional() @IsString() @MaxLength(2000) advice?: string;
}

export class CreatePrescriptionDto extends DraftPrescriptionDto {
  @ApiPropertyOptional({ description: 'Save as a draft: not sent to the pharmacy until issued.' }) @IsOptional() @IsBoolean() draft?: boolean;
}

export class RevisePrescriptionDto extends DraftPrescriptionDto {
  @ApiProperty({ description: 'Why the prescription is being changed.' }) @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class CancelDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

export class CompleteEncounterDto {
  @ApiPropertyOptional({ description: 'Sets or changes the department, if not already recorded.' }) @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) followUpInstructions?: string;
  @ApiPropertyOptional({ example: '2030-06-01' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) followUpDate?: string;
}

export class HistoryQuery {
  @IsOptional() @Type(() => Boolean) @IsBoolean() includeHistory?: boolean;
}
