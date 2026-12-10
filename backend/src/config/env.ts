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
  /** Hosts health records may be pushed to (suffixes, comma separated). The gateway token travels with a push, so anything else is refused. Default for sandbox and production: ndhm.gov.in,abdm.gov.in. */
  ABDM_DATA_PUSH_HOSTS: z.string().optional(),
  ABDM_CLIENT_ID: z.string().optional(),
  ABDM_CLIENT_SECRET: z.string().optional(),
  ABDM_CALLBACK_BASE_URL: z.string().url().optional(),
  // Base URLs default per mode (see abdm/settings.ts); override only if NHA gives you different hosts.
  ABDM_GATEWAY_URL: z.string().url().optional(),
  ABDM_ABHA_URL: z.string().url().optional(),
  ABDM_CM_ID: z.string().optional(),
  ABDM_PHR_SHARE_URL: z.string().url().optional(),
  /** The patient health record app's address (the face authentication QR code points to it). Defaults per mode. */
  ABDM_PHR_URL: z.string().url().optional(),
  /** 32 random bytes, base64. Encrypts ABHA data at rest; ABDM features stay off without it. */
  ABDM_DATA_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'ABDM_DATA_KEY must be 32 bytes, base64').optional(),
  ABDM_SHARE_TOKEN_EXPIRY_SECONDS: z.coerce.number().int().positive().default(3600),
  /** Folder for uploaded files (stored encrypted). Use durable, backed-up storage in production. */
  FILE_STORAGE_DIR: z.string().default('storage/files'),
  /** 32 random bytes, base64. Encrypts uploaded files; falls back to a key derived from ABDM_DATA_KEY. */
  FILE_DATA_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'FILE_DATA_KEY must be 32 bytes, base64').optional(),
  /** Identifier namespace in FHIR documents (UHID, staff, facility). Defaults to urn:hms:<hospital code>. */
  FHIR_IDENTIFIER_BASE: z.string().regex(/^(urn:[a-z0-9][a-z0-9-]*:\S+|https:\/\/\S+)$/i, 'FHIR_IDENTIFIER_BASE must be a urn: or https:// URI').optional(),
  /** Official HL7 FHIR validator (validator_cli.jar) and the NRCeS IG package (package.tgz). Both, or validation does not run. */
  FHIR_VALIDATOR_JAR: z.string().optional(),
  FHIR_IG_PACKAGE: z.string().optional(),
  JAVA_BIN: z.string().default('java'),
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
  if (env.NODE_ENV === 'production') {
    // Values that ship in this repository (the example file, the test file, the local database) must never run in production.
    const problems: string[] = [];
    if (/change_?me|example|placeholder|secret_?here/i.test(env.JWT_ACCESS_SECRET) || /^(.)\1+$/.test(env.JWT_ACCESS_SECRET)) problems.push('JWT_ACCESS_SECRET is a placeholder');
    if (env.DATABASE_URL.includes('hms_dev_password')) problems.push('DATABASE_URL uses the development database password');
    for (const [name, key] of [['ABDM_DATA_KEY', env.ABDM_DATA_KEY], ['FILE_DATA_KEY', env.FILE_DATA_KEY]] as const) {
      if (key && Buffer.from(key, 'base64').toString('latin1').startsWith('hms-test-only')) problems.push(`${name} is the test key`);
    }
    if (problems.length) throw new Error(`Unsafe production configuration: ${problems.join('; ')}`);
  }
  return env;
}
