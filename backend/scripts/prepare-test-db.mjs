// Applies migrations to the disposable test database (hms_test) using values from .env.test.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const env = { ...process.env };
for (const line of readFileSync(new URL('../.env.test', import.meta.url), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}
const r = spawnSync('npx', ['prisma', 'migrate', 'deploy'], { env, stdio: 'inherit', shell: true });
process.exit(r.status ?? 1);
