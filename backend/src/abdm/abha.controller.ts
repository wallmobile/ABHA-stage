import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateNested } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { AADHAAR_INVALID_MESSAGE, AADHAAR_PATTERN } from './aadhaar';
import { AbhaService } from './abha.service';
import type { LoginMethod } from './client/abdm-client';

const OTP = /^\d{6}$/;
const MOBILE = /^[6-9]\d{9}$/;
const METHODS = ['ABHA_OTP', 'AADHAAR_OTP', 'ADDRESS_MOBILE_OTP', 'ADDRESS_AADHAAR_OTP', 'AADHAAR_NUMBER_OTP', 'MOBILE_NUMBER_OTP'];

class ConsentDto {
  /** CRT_ABHA_102: the ABDM terms and conditions were shown in full and agreed to. */
  @IsBoolean() termsAccepted: boolean;
  @IsBoolean() aadhaarSharing: boolean;
  @IsBoolean() recordLinking: boolean;
  @IsBoolean() recordSharing: boolean;
  @IsBoolean() anonymisedUse: boolean;
  @IsBoolean() workerConfirmed: boolean;
  @IsBoolean() beneficiaryConfirmed: boolean;
  @IsOptional() @IsString() @MaxLength(120) beneficiaryName?: string;
}

class EnrolStartDto {
  @IsUUID() facilityId: string;
  @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar: string;
  @ValidateNested() @Type(() => ConsentDto) consent: ConsentDto;
}

class FaceStartDto {
  @IsUUID() facilityId: string;
  /**
   * CRT_ABHA_102_FA: checked before any QR code is generated. The face init call does not take it and it is not kept;
   * the screen sends it again with the communication mobile to create the ABHA.
   */
  @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar: string;
  @ValidateNested() @Type(() => ConsentDto) consent: ConsentDto;
}

class FaceCompleteDto {
  @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar: string;
  @Matches(MOBILE, { message: 'mobile must be a 10-digit Indian mobile number' }) mobile: string;
}

class EnrolResendDto {
  @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar: string;
}

class EnrolVerifyDto {
  @Matches(OTP, { message: 'OTP must be 6 digits' }) otp: string;
  @Matches(MOBILE, { message: 'mobile must be a 10-digit Indian mobile number' }) mobile: string;
}

class MobileDto {
  @Matches(MOBILE, { message: 'mobile must be a 10-digit Indian mobile number' }) mobile: string;
}

class AddressDto {
  @IsString() @MaxLength(30) abhaAddress: string;
}

class AddressSearchDto extends AddressDto {
  @IsUUID() facilityId: string;
}

class VerifyStartDto {
  @IsUUID() facilityId: string;
  @IsIn(METHODS) method: LoginMethod;
  @IsOptional() @IsString() @MaxLength(20) abhaNumber?: string;
  @IsOptional() @IsString() @MaxLength(60) abhaAddress?: string;
  @IsOptional() @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar?: string;
  @IsOptional() @Matches(MOBILE, { message: 'Please enter a valid mobile number.' }) mobile?: string;
}

class VerifyResendDto {
  @IsOptional() @Matches(AADHAAR_PATTERN, { message: AADHAAR_INVALID_MESSAGE }) aadhaar?: string;
}

class MobileSearchDto {
  @IsUUID() facilityId: string;
  @Matches(MOBILE, { message: 'Please enter a valid mobile number.' }) mobile: string;
}

class ChooseDto {
  @IsInt() @Min(0) index: number;
}

class OtpDto {
  @Matches(OTP, { message: 'OTP must be 6 digits' }) otp: string;
}

class LinkDto {
  @IsUUID() sessionId: string;
  @IsOptional() @IsBoolean() confirmMismatch?: boolean;
}

/** Internal API. The ABDM operation behind each route is listed in docs/abdm/m1-implementation.md. */
@ApiTags('abha')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class AbhaController {
  constructor(
    private readonly abha: AbhaService,
    private readonly audit: AuditService,
  ) {}

  @Post('enrol/otp')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  start(@Body() dto: EnrolStartDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.startEnrolment(user, meta, dto.facilityId, dto.aadhaar, dto.consent);
  }

  @Post('enrol/face')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  startFace(@Body() dto: FaceStartDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.startFaceEnrolment(user, meta, dto.facilityId, dto.consent);
  }

  @Get('enrol/:id/face/status')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  faceStatus(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.faceStatus(user, meta, id);
  }

  @Post('enrol/:id/face/complete')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  completeFace(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FaceCompleteDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.completeFaceEnrolment(user, meta, id, dto.aadhaar, dto.mobile);
  }

  @Post('enrol/:id/resend')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  resendEnrol(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EnrolResendDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.resendEnrolmentOtp(user, meta, id, dto.aadhaar);
  }

  @Post('enrol/:id/verify')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  verifyEnrol(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EnrolVerifyDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.verifyEnrolment(user, meta, id, dto.otp, dto.mobile);
  }

  @Post('enrol/:id/mobile/otp')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  mobileOtp(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MobileDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.mobileOtp(user, meta, id, dto.mobile);
  }

  @Post('enrol/:id/mobile/verify')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  mobileVerify(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EnrolVerifyDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.mobileVerify(user, meta, id, dto.otp, dto.mobile);
  }

  @Get('enrol/:id/address-suggestions')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  suggestions(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.addressSuggestions(user, meta, id);
  }

  @Post('enrol/:id/address')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  createAddress(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddressDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.createAddress(user, meta, id, dto.abhaAddress.trim().toLowerCase());
  }

  @Post('address/search')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  searchAddress(@Body() dto: AddressSearchDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.searchAddress(user, meta, dto.facilityId, dto.abhaAddress);
  }

  @Post('verify/otp')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  startVerify(@Body() dto: VerifyStartDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.startVerification(user, meta, dto);
  }

  @Post('verify/:id/resend')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  resendVerify(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyResendDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.resendVerificationOtp(user, meta, id, dto.aadhaar);
  }

  @Post('find/search')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  findByMobile(@Body() dto: MobileSearchDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.searchByMobile(user, meta, dto.facilityId, dto.mobile);
  }

  @Post('find/:id/otp')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  choose(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChooseDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.chooseAccount(user, meta, id, dto.index);
  }

  @Post('verify/:id/confirm')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  confirm(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OtpDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.confirmVerification(user, meta, id, dto.otp);
  }

  /** After a mobile number login: the person picks which of the ABHAs on that mobile to open. */
  @Post('verify/:id/select')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  selectAccount(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChooseDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.selectAccount(user, meta, id, dto.index);
  }

  @Get('sessions/:id')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  session(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.abha.get(user, id);
  }

  @Post('sessions/:id/mobile-update/otp')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  updateMobileOtp(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MobileDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.updateMobileOtp(user, meta, id, dto.mobile);
  }

  @Post('sessions/:id/mobile-update/verify')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  updateMobileVerify(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EnrolVerifyDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.updateMobileVerify(user, meta, id, dto.otp, dto.mobile);
  }

  @Get('sessions/:id/card')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  card(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.card(user, meta, id);
  }

  @Get('sessions/:id/qr')
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  qr(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.qr(user, meta, id);
  }

  @Post('patients/:patientId/link')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABHA_MANAGE)
  link(@Param('patientId', ParseUUIDPipe) patientId: string, @Body() dto: LinkDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.abha.link(user, meta, patientId, dto.sessionId, dto.confirmMismatch);
  }

  @Get('patients/:patientId')
  @RequirePermissions(PERMISSIONS.ABHA_READ)
  async patient(@Param('patientId', ParseUUIDPipe) patientId: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const result = await this.abha.patientAbha(user, patientId);
    await this.audit.record({ action: 'patient.abha.read', resourceType: 'Patient', resourceId: patientId, tenantId: user.tenantId, userId: user.id }, meta);
    return result;
  }
}
