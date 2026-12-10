// Builds the FHIR documents the application produces and checks them with the official HL7 validator.
//
//   npm run fhir:validate
//
// Needs: Java 17+ (JAVA_HOME or on the PATH), the validator (FHIR_VALIDATOR_JAR) and the NRCeS package (FHIR_IG_PACKAGE, a .tgz).
// The validator loads the FHIR base packages from its cache (~/.fhir/packages) and downloads them on the first run.
// Fails (exit 1) on any error, and on any warning that is not on the short list below. The list is what a run WITHOUT a
// terminology server cannot decide; every other warning (for example a missing narrative or performer) is a defect.
// Runs on synthetic data only; the documents are written to a temporary folder and removed afterwards.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const jar = process.env.FHIR_VALIDATOR_JAR;
const ig = process.env.FHIR_IG_PACKAGE;
if (!jar || !ig || !existsSync(jar) || !existsSync(ig)) {
  console.error('Set FHIR_VALIDATOR_JAR (validator_cli.jar) and FHIR_IG_PACKAGE (the NRCeS package .tgz) to existing files.');
  process.exit(2);
}
const javaBin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';

/** What cannot be decided without a terminology server: not defects of our documents. */
const ALLOWED_WARNINGS = [
  /Unable to validate code (.* )?without using server/,
  /Unable to validate code '[^']*' in system '[^']*' because the validator is running without terminology services/,
];

const dir = mkdtempSync(join(tmpdir(), 'hms-fhir-validate-'));
try {
  // 1. The documents: every type from fixtures, and the whole journey (needs the test database).
  const env = { ...process.env, FHIR_DUMP_DIR: dir };
  const jest = (args) => spawnSync(process.execPath, [join(dirname(createRequire(join(root, 'package.json')).resolve('jest/package.json')), 'bin', 'jest.js'), '--runInBand', '--forceExit', ...args], { cwd: root, env, encoding: 'utf8' });
  let r = jest(['src/fhir/documents.spec.ts']);
  if (r.status) { console.error(r.stdout, r.stderr); process.exit(1); }
  if (process.env.FHIR_SKIP_JOURNEY !== '1') {
    const prep = spawnSync(process.execPath, [join(root, 'scripts', 'prepare-test-db.mjs')], { cwd: root, env, encoding: 'utf8' });
    if (prep.status) { console.error(prep.stdout, prep.stderr); process.exit(1); }
    r = jest(['test/full-journey.e2e-spec.ts']);
    if (r.status) { console.error(r.stdout, r.stderr); process.exit(1); }
  }
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f));
  if (files.length < 5) { console.error(`Only ${files.length} documents were written; expected at least 5.`); process.exit(1); }
  console.log(`Validating ${files.length} documents with the official validator (this takes a minute)...`);

  // 2. The validator.
  const v = spawnSync(javaBin, ['-jar', jar, '-version', '4.0.1', '-ig', ig, '-tx', 'n/a', ...files], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000 });
  if (v.error) { console.error(`Could not run Java: ${v.error.message}`); process.exit(2); }
  const out = `${v.stdout}\n${v.stderr}`;
  if (/Unable to load validationEngine/.test(out)) { console.error(out.split('\n').slice(0, 40).join('\n')); process.exit(2); }

  // 3. Judge it.
  const perFile = out.split(/^-- /m).slice(1);
  let bad = 0;
  let allowed = 0;
  for (const block of perFile) {
    const name = block.split(/ -{5,}/)[0].split(/[\\/]/).pop();
    for (const line of block.split(/\r?\n/)) {
      const m = line.match(/^\s+(Error|Fatal|Warning)\s+@\s+(\S+)[^:]*:\s*(.*)$/) ?? line.match(/^\s+(Error|Fatal|Warning)\s+@\s+(.*)$/);
      if (!m) continue;
      const severity = m[1];
      if (severity === 'Warning' && ALLOWED_WARNINGS.some((re) => re.test(line))) { allowed++; continue; }
      bad++;
      console.log(`${name}: ${line.trim().slice(0, 260)}`);
    }
  }
  const summaries = [...out.matchAll(/^(\*FAILURE\*|Success|Failure): (\d+) errors?, (\d+) warnings?/gm)];
  console.log(`${summaries.length} documents checked, ${allowed} warnings that need a terminology server (allowed), ${bad} problems.`);
  if (summaries.length !== files.length) { console.error(`Expected a result for each of ${files.length} documents, got ${summaries.length}.`); process.exit(1); }
  process.exit(bad ? 1 : 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
