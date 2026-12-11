import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsISO8601, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CurrentUser, Meta, type AuthUser, type RequestMeta } from '../../common/auth.types';
import { ACCESS_MODES, HI_TYPES, PURPOSES } from './hiu-rules';
import { HiuService } from './hiu.service';

class CreateConsentRequestDto {
  @IsUUID() facilityId: string;
  @IsUUID() patientId: string;
  @IsIn(Object.keys(PURPOSES)) purposeCode: string;
  @IsArray() @ArrayMaxSize(HI_TYPES.length) @IsString({ each: true }) hiTypes: string[];
  @IsISO8601() rangeFrom: string;
  @IsISO8601() rangeTo: string;
  @IsISO8601() dataEraseAt: string;
  @IsIn(ACCESS_MODES as unknown as string[]) accessMode: string;
  @IsOptional() @IsString() @MaxLength(80) hipId?: string;
}

class ListQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() patientId?: string;
}

class DataRequestDto {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}

/**
 * M3 (HIU) for hospital staff: ask a patient's consent manager for records another provider holds, follow the
 * request, and read what came back. Records are clinical content, so reading needs the clinical role.
 */
@ApiTags('abdm-hiu')
@ApiBearerAuth()
@Controller({ path: 'abdm/hiu', version: '1' })
export class HiuController {
  constructor(private readonly hiu: HiuService) {}

  @Get('options')
  options() {
    return { purposes: Object.entries(PURPOSES).map(([code, text]) => ({ code, text })), hiTypes: HI_TYPES, accessModes: ACCESS_MODES };
  }

  @Post('consent-requests')
  create(@Body() dto: CreateConsentRequestDto, @CurrentUser() user: AuthUser) {
    return this.hiu.createRequest(user, dto);
  }

  @Get('consent-requests')
  list(@Query() q: ListQuery, @CurrentUser() user: AuthUser) {
    return this.hiu.list(user, q);
  }

  @Get('consent-requests/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.hiu.get(user, id);
  }

  @Post('consent-requests/:id/refresh')
  @HttpCode(200)
  refresh(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.hiu.refresh(user, id);
  }

  @Post('artefacts/:id/request-data')
  @HttpCode(202)
  requestData(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DataRequestDto, @CurrentUser() user: AuthUser) {
    return this.hiu.requestData(user, id, dto);
  }

  @Get('data-requests/:id')
  dataRequest(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.hiu.dataRequest(user, id);
  }

  @Get('data-requests/:id/records/:recordId')
  record(@Param('id', ParseUUIDPipe) id: string, @Param('recordId', ParseUUIDPipe) recordId: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.hiu.record(user, id, recordId, meta);
  }
}
