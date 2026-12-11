import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock';
import { AbdmController } from './abdm.controller';
import { AbhaController } from './abha.controller';
import { AbhaService } from './abha.service';
import { BridgeController } from './bridge.controller';
import { BridgeService } from './bridge.service';
import { CallbackController } from './callback.controller';
import { ABDM_FETCH, AbdmClient, type AbdmFetch } from './client/abdm-client';
import { ABDM_MOCK, createMockAbdm, type MockAbdm } from './client/mock-transport';
import { FieldCrypto } from './crypto';
import { ScanShareController } from './scan-share.controller';
import { ScanShareService } from './scan-share.service';
import { AbdmSettings } from './settings';

@Module({
  controllers: [AbdmController, BridgeController, AbhaController, ScanShareController, CallbackController],
  providers: [
    AbdmSettings,
    FieldCrypto,
    AbdmClient,
    AbhaService,
    BridgeService,
    ScanShareService,
    { provide: CLOCK, useValue: systemClock },
    // The simulator exists only in mock mode, which AbdmSettings disables in production.
    { provide: ABDM_MOCK, inject: [AbdmSettings], useFactory: (s: AbdmSettings): MockAbdm | null => (s.mode === 'mock' ? createMockAbdm() : null) },
    {
      provide: ABDM_FETCH,
      inject: [ABDM_MOCK],
      useFactory: (mock: MockAbdm | null): AbdmFetch => mock?.fetch ?? ((url, init) => fetch(url, init)),
    },
  ],
  // The FHIR documents include a verified ABHA number, which only FieldCrypto can read.
  exports: [AbdmSettings, FieldCrypto, AbdmClient, ABDM_MOCK],
})
export class AbdmModule {}
