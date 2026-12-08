import { z } from 'zod';
import { isUnsafeTrustProxy } from '../common/trust-proxy';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'sandbox', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(14),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  /** Proxies allowed to pass on the client address (see common/trust-proxy.ts). */
  TRUST_PROXY: z
    .string()
    .default('loopback')
    .refine((v) => !isUnsafeTrustProxy(v), 'TRUST_PROXY must name the proxies (e.g. loopback or an IP), not trust everyone'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  JOBS_ENABLED: bool.default(true),
  ABDM_MODE: z.enum(['mock', 'sandbox', 'production']).default('mock'),
  ABDM_CLIENT_ID: z.string().optional(),
  ABDM_CLIENT_SECRET: z.string().optional(),
  ABDM_CALLBACK_BASE_URL: z.string().url().optional(),
  // Base URLs default per mode (see abdm/settings.ts); override only if NHA gives you different hosts.
  ABDM_GATEWAY_URL: z.string().url().optional(),
  ABDM_ABHA_URL: z.string().url().optional(),
  ABDM_CM_ID: z.string().optional(),
  ABDM_PHR_SHARE_URL: z.string().url().optional(),
  /** 32 random bytes, base64. Encrypts ABHA data at rest; ABDM features stay off without it. */
  ABDM_DATA_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'ABDM_DATA_KEY must be 32 bytes, base64').optional(),
  ABDM_SHARE_TOKEN_EXPIRY_SECONDS: z.coerce.number().int().positive().default(3600),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  // Treat blank values (e.g. `ABDM_CLIENT_ID=`) as unset.
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ''));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const env = parsed.data;
  if (env.ABDM_MODE !== 'mock' && (!env.ABDM_CLIENT_ID || !env.ABDM_CLIENT_SECRET)) {
    throw new Error(`ABDM_MODE=${env.ABDM_MODE} requires ABDM_CLIENT_ID and ABDM_CLIENT_SECRET`);
  }
  return env;
}
