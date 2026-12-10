import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Issue } from './conformance';

export interface ValidatorConfig { java: string; jar: string; ig: string }
export interface ValidationResult { status: 'PASSED' | 'FAILED'; issues: Issue[] }

const TIMEOUT_MS = 10 * 60_000;

/**
 * The official HL7 FHIR validator, run against the NRCeS IG package with no terminology server (-tx n/a), so no
 * patient data leaves this machine. Terminology bindings are therefore not checked. Each run starts a Java process
 * that loads the FHIR packages, which takes tens of seconds: run it from the job queue only.
 */
export async function runOfficialValidator(cfg: ValidatorConfig, bundle: unknown): Promise<ValidationResult> {
  const dir = await mkdtemp(join(tmpdir(), 'hms-fhir-'));
  try {
    const input = join(dir, 'bundle.json');
    const output = join(dir, 'outcome.json');
    await writeFile(input, JSON.stringify(bundle), { mode: 0o600 });
    const args = ['-jar', cfg.jar, input, '-version', '4.0.1', '-ig', cfg.ig, '-tx', 'n/a', '-output', output];
    await new Promise<void>((resolve, reject) => {
      const p = spawn(cfg.java, args, { stdio: 'ignore', timeout: TIMEOUT_MS });
      p.on('error', reject);
      // The validator exits non-zero when it finds errors; the outcome file is what counts.
      p.on('close', () => resolve());
    });
    return parseOutcome(JSON.parse(await readFile(output, 'utf8')));
  } finally {
    // The bundle holds patient data: never leave it in the temp folder.
    await rm(dir, { recursive: true, force: true });
  }
}

/** Reads the validator's OperationOutcome (or a Bundle of them). Errors and fatal issues fail the document. */
export function parseOutcome(json: unknown): ValidationResult {
  const outcomes: Record<string, unknown>[] = [];
  const o = json as { resourceType?: string; entry?: { resource: Record<string, unknown> }[] };
  if (o.resourceType === 'OperationOutcome') outcomes.push(o as Record<string, unknown>);
  else if (o.resourceType === 'Bundle') outcomes.push(...(o.entry ?? []).map((e) => e.resource).filter((r) => r?.resourceType === 'OperationOutcome'));
  else throw new Error('The validator did not produce an OperationOutcome');

  const issues: Issue[] = [];
  for (const oc of outcomes) {
    for (const i of (oc.issue as { severity?: string; diagnostics?: string; details?: { text?: string }; expression?: string[]; location?: string[] }[] | undefined) ?? []) {
      if (i.severity !== 'error' && i.severity !== 'fatal' && i.severity !== 'warning') continue;
      issues.push({
        severity: i.severity === 'warning' ? 'warning' : 'error',
        path: i.expression?.[0] ?? i.location?.[0] ?? '',
        message: (i.details?.text ?? i.diagnostics ?? 'Validation issue').slice(0, 500),
      });
    }
  }
  return { status: issues.some((i) => i.severity === 'error') ? 'FAILED' : 'PASSED', issues: issues.slice(0, 200) };
}
