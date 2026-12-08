import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CLOCK, type Clock } from '../common/clock';
import type { Env } from '../config/env';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Payloads carry record ids only: never put patient data or secrets in a job. */
export type JobPayload = Record<string, string>;
export type JobHandler = (payload: JobPayload) => Promise<void>;

const POLL_MS = 2_000;
const STALE_LOCK_MS = 5 * 60_000;
const BACKOFF_MS = 5_000;

interface ClaimedJob {
  id: string;
  type: string;
  payload: JobPayload;
  attempts: number;
  maxAttempts: number;
}

/**
 * Durable background work in PostgreSQL. Jobs survive restarts, are claimed with SKIP LOCKED so several API
 * instances can share the table, and are retried with exponential backoff. Handlers must be safe to run twice.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Jobs');
  private readonly handlers = new Map<string, JobHandler>();
  private timer?: NodeJS.Timeout;
  private draining?: Promise<void>;
  private again = false;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private get enabled() {
    return this.config.get('JOBS_ENABLED', { infer: true });
  }

  register(type: string, handler: JobHandler) {
    this.handlers.set(type, handler);
  }

  onApplicationBootstrap() {
    if (!this.enabled) return this.logger.warn('JOBS_ENABLED=false: background jobs are queued but not run by this instance');
    this.timer = setInterval(() => this.kick(), POLL_MS);
    this.timer.unref();
    this.kick();
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.draining;
  }

  /** Adds a job. Pass a transaction client to commit it together with the data it refers to. */
  async enqueue(type: string, payload: JobPayload, opts: { maxAttempts?: number; tx?: Prisma.TransactionClient } = {}) {
    await (opts.tx ?? this.prisma).job.create({
      data: { type, payload, maxAttempts: opts.maxAttempts ?? 5, runAt: this.clock.now() },
    });
  }

  /** Starts processing now rather than at the next poll. */
  kick() {
    if (!this.enabled || this.stopped) return;
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = this.drain()
      .catch((e: Error) => this.logger.error(`Job processing stopped: ${e.name}`))
      .finally(() => {
        this.draining = undefined;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Resolves once every job that is due has run (used by tests). */
  async idle() {
    this.kick();
    while (this.draining) await this.draining;
  }

  private async drain() {
    for (let job = await this.claim(); job; job = await this.claim()) {
      await this.run(job);
      if (this.stopped) return;
    }
  }

  private async claim(): Promise<ClaimedJob | undefined> {
    const types = [...this.handlers.keys()];
    if (!types.length || this.stopped) return undefined;
    const now = this.clock.now();
    // Timestamp columns hold UTC without a zone. Send explicit UTC text so the database session's own
    // time zone (IST on a developer machine) can never shift the comparison.
    const utc = (d: Date) => d.toISOString().replace('Z', '');
    const at = utc(now);
    const stale = utc(new Date(now.getTime() - STALE_LOCK_MS));
    const rows = await this.prisma.$queryRaw<ClaimedJob[]>`
      UPDATE "Job" SET "status" = 'RUNNING', "lockedAt" = ${at}::timestamp, "attempts" = "attempts" + 1
      WHERE "id" = (
        SELECT "id" FROM "Job"
        WHERE "type" = ANY(${types})
          AND (("status" = 'PENDING' AND "runAt" <= ${at}::timestamp)
            OR ("status" = 'RUNNING' AND "lockedAt" < ${stale}::timestamp))
        ORDER BY "runAt"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id", "type", "payload", "attempts", "maxAttempts"`;
    return rows[0];
  }

  private async run(job: ClaimedJob) {
    try {
      await this.handlers.get(job.type)!(job.payload);
      await this.prisma.job.update({ where: { id: job.id }, data: { status: 'DONE', lockedAt: null, lastError: null } });
    } catch (e) {
      const final = job.attempts >= job.maxAttempts;
      // Only the error class is kept: messages can carry data from the failed record.
      const lastError = (e as Error).name || 'Error';
      this.logger.error(`Job ${job.type} ${job.id} failed (attempt ${job.attempts}/${job.maxAttempts}): ${lastError}`);
      await this.prisma.job.update({
        where: { id: job.id },
        data: {
          status: final ? 'FAILED' : 'PENDING', lockedAt: null, lastError,
          runAt: new Date(this.clock.now().getTime() + BACKOFF_MS * 2 ** (job.attempts - 1)),
        },
      });
    }
  }
}
