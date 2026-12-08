import { Global, Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock';
import { JobsService } from './jobs.service';

@Global()
@Module({ providers: [JobsService, { provide: CLOCK, useValue: systemClock }], exports: [JobsService] })
export class JobsModule {}
