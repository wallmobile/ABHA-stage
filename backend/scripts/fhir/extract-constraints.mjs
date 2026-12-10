// Builds src/fhir/nrces-constraints.json from the NRCeS FHIR IG package (ndhm.in, CC0-1.0).
//   node scripts/fhir/extract-constraints.mjs <path to the extracted package/ folder>
// Only what the structural pre-check needs is kept: required and capped elements, fixed values, reference target
// types, and the Composition section slices. It is not a substitute for the official HL7 validator.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/fhir/extract-constraints.mjs <package dir>');
const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const PROFILES = [
  'DocumentBundle', 'OPConsultRecord', 'PrescriptionRecord', 'DiagnosticReportRecord', 'DischargeSummaryRecord',
  'Patient', 'Practitioner', 'Organization', 'Encounter', 'Condition', 'AllergyIntolerance', 'MedicationRequest', 'MedicationStatement',
  'Observation', 'ObservationVitalSigns', 'ObservationBodyMeasurement', 'DiagnosticReportLab', 'DiagnosticReportImaging',
  'DocumentReference', 'Media', 'Procedure', 'FamilyMemberHistory', 'ServiceRequest', 'CarePlan', 'Appointment',
];
const sd = (name) => JSON.parse(readFileSync(join(dir, `StructureDefinition-${name}.json`), 'utf8'));
// Target profiles can be NRCeS profiles (DiagnosticReportLab -> DiagnosticReport) or base resources.
const typeOf = (url) => {
  const name = url.split('/').pop();
  try { return sd(name).type; } catch { return name; }
};

const out = { source: `${pkg.name}#${pkg.version} (${pkg.canonical})`, profiles: {} };
for (const name of PROFILES) {
  const def = sd(name);
  const elements = [];
  const slices = [];
  const entrySlices = [];
  for (const e of def.snapshot.element) {
    const fixedKey = Object.keys(e).find((k) => k.startsWith('fixed') || k.startsWith('pattern'));
    if (e.id.includes(':')) {
      // Section slices of a Composition: the fixed section code and the allowed entry types.
      // Entry slices of a single-section Composition (closed, by entry.type).
      const es = e.id.match(/^Composition\.section\.entry:([A-Za-z]+)(\.type)?$/);
      if (es) {
        let s = entrySlices.find((x) => x.name === es[1]);
        if (!s) entrySlices.push((s = { name: es[1] }));
        if (es[2]) s.type = e.fixedUri ?? e.patternUri;
        else { s.targets = [...new Set((e.type ?? []).flatMap((t) => t.targetProfile ?? []).map(typeOf))]; s.max = e.max; }
        continue;
      }
      const m = e.id.match(/^Composition\.section:([A-Za-z]+)\.(code\.coding\.code|entry)$/);
      if (m) {
        let s = slices.find((x) => x.name === m[1]);
        if (!s) slices.push((s = { name: m[1] }));
        if (m[2] === 'code.coding.code') s.code = e.fixedCode ?? e.patternCode;
        else s.entryTypes = [...new Set((e.type ?? []).flatMap((t) => t.targetProfile ?? []).map(typeOf))];
      }
      continue;
    }
    // A Reference to "Resource" allows any target: no restriction to record.
    const targets = [...new Set((e.type ?? []).flatMap((t) => (t.code === 'Reference' ? t.targetProfile ?? [] : [])).map(typeOf))].filter((t) => t !== 'Resource');
    const keep = (e.min ?? 0) > 0 || (e.max && e.max !== '*' && e.base?.max !== e.max) || fixedKey || targets.length;
    if (!keep || e.path === def.type) continue;
    elements.push({
      path: e.path, min: e.min ?? 0, max: e.max ?? '*',
      ...(fixedKey ? { fixed: e[fixedKey], pattern: fixedKey.startsWith('pattern') } : {}),
      ...(targets.length ? { targets } : {}),
    });
  }
  out.profiles[def.url] = {
    name, type: def.type, elements,
    ...(slices.length ? { sections: slices.filter((s) => s.code) } : {}),
    ...(entrySlices.length ? { entrySlices: entrySlices.filter((s) => s.type) } : {}),
  };
}
const target = new URL('../../src/fhir/nrces-constraints.json', import.meta.url);
writeFileSync(target, JSON.stringify(out, null, 1) + '\n');
console.log(`wrote ${Object.keys(out.profiles).length} profiles from ${out.source}`);
