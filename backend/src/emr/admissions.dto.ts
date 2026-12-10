import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { DOSE_TIMINGS, MEDICATION_ROUTES } from '../clinical/clinical.dto';
import { PageQuery } from '../common/tenant-scope';

export const DISPOSITIONS = ['ROUTINE', 'REFERRED', 'AGAINST_MEDICAL_ADVICE', 'DECEASED'] as const;
export const CONDITIONS = ['RECOVERED', 'IMPROVED', 'UNCHANGED', 'DETERIORATED'] as const;

export class AdmitDto {
  @ApiProperty() @IsUUID() patientId: string;
  @ApiProperty() @IsUUID() facilityId: string;
  @ApiProperty() @IsUUID() attendingDoctorId: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() departmentId?: string;
  @ApiProperty({ description: 'Reason for admission / provisional diagnosis.' }) @IsString() @MinLength(3) @MaxLength(500) reason: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) ward?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) bed?: string;
  @ApiPropertyOptional({ description: 'Defaults to now. May be up to 7 days in the past (late entry), never in the future.' })
  @IsOptional() @IsISO8601({ strict: true }) admittedAt?: string;
}

export class UpdateAdmissionDto {
  @ApiPropertyOptional({ description: 'Transfer of care.' }) @IsOptional() @IsUUID() attendingDoctorId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) ward?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) bed?: string;
}

export class AdmissionListQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @IsIn(['ADMITTED', 'DISCHARGED', 'CANCELLED']) status?: 'ADMITTED' | 'DISCHARGED' | 'CANCELLED';
}

export class AdmissionGetQuery {
  @IsOptional() @Type(() => Boolean) @IsBoolean() includeHistory?: boolean;
}

export class DischargeMedicationDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) medicineName: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) dose: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(60) frequency: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(365) durationDays?: number;
  @ApiPropertyOptional({ enum: MEDICATION_ROUTES }) @IsOptional() @IsIn(MEDICATION_ROUTES) route?: (typeof MEDICATION_ROUTES)[number];
  @ApiPropertyOptional({ enum: DOSE_TIMINGS }) @IsOptional() @IsIn(DOSE_TIMINGS) timing?: (typeof DOSE_TIMINGS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) instructions?: string;
}

/** Every field is optional while drafting; discharge checks that the required ones are filled. */
export class DischargeSummaryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) presentingComplaints?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) finalDiagnosis?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(8000) hospitalCourse?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) procedures?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(8000) investigations?: string;
  @ApiPropertyOptional({ enum: CONDITIONS }) @IsOptional() @IsIn(CONDITIONS) conditionAtDischarge?: (typeof CONDITIONS)[number];
  @ApiPropertyOptional({ enum: DISPOSITIONS }) @IsOptional() @IsIn(DISPOSITIONS) disposition?: (typeof DISPOSITIONS)[number];
  @ApiPropertyOptional({ type: [DischargeMedicationDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => DischargeMedicationDto) medications?: DischargeMedicationDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) advice?: string;
  @ApiPropertyOptional({ example: '2030-06-01' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) followUpDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) followUpInstructions?: string;
}

export class AmendDischargeSummaryDto extends DischargeSummaryDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class CancelAdmissionDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}
