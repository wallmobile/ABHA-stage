import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock';
import { AbdmController } from './abdm.controller';
import { AbhaController } from './abha.controller';
import { AbhaService } from './abha.service';
import { CallbackController } from './callback.controller';
import { ABDM_FETCH, AbdmClient, type AbdmFetch } from './client/abdm-client';
import { createMockAbdm } from './client/mock-transport';
import { FieldCrypto } from './crypto';
import { ScanShareController } from './scan-share.controller';
import { ScanShareService } from './scan-share.service';
import { AbdmSettings } from './settings';

@Module({
  controllers: [AbdmController, AbhaController, ScanShareController, CallbackController],
  providers: [
    AbdmSettings,
    FieldCrypto,
    AbdmClient,
    AbhaService,
    ScanShareService,
    { provide: CLOCK, useValue: systemClock },
    {
      provide: ABDM_FETCH,
      inject: [AbdmSettings],
      // The simulator is wired in only for mock mode, which AbdmSettings disables in production.
      useFactory: (s: AbdmSettings): AbdmFetch => (s.mode === 'mock' ? createMockAbdm().fetch : (url, init) => fetch(url, init)),
    },
  ],
})
export class AbdmModule {}
