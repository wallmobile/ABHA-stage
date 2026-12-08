// Starts a local embedded PostgreSQL (development/testing only; production uses a managed PostgreSQL).
import { existsSync } from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';

const dir = new URL('../.pgdata', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const port = Number(process.env.PGPORT ?? 54329);
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'hms', password: 'hms_dev_password', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] });

if (!existsSync(`${dir}/PG_VERSION`)) await pg.initialise();
await pg.start();
try {
  await pg.createDatabase('hms');
} catch {
  /* already exists */
}
try {
  await pg.createDatabase('hms_test');
} catch {
  /* already exists */
}
console.log(`PostgreSQL ready on port ${port}: postgresql://hms:hms_dev_password@localhost:${port}/hms`);

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
