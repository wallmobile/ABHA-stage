import constraints from './nrces-constraints.json';
import type { Bundle, Resource } from './documents';

/**
 * Structural pre-check of a document bundle against the NRCeS IG 6.5.0 profiles (cardinality, fixed values,
 * reference targets, section slices), plus document-bundle rules every FHIR document must meet (resolvable
 * references, the Composition first, coded values complete, narrative well formed).
 *
 * It is NOT the official HL7 validator: it does not check terminology, invariants written in FHIRPath, or the
 * base FHIR rules in full. A document passing it can still fail the official validator; see validator.ts.
 */

export interface Issue { severity: 'error' | 'warning'; path: string; message: string }
interface ElementRule { path: string; min: number; max: string; fixed?: unknown; pattern?: boolean; targets?: string[] }
interface ProfileRules {
  name: string; type: string; elements: ElementRule[];
  sections?: { name: string; code: string; entryTypes: string[] }[];
  /** Closed entry slices of a single-section Composition, told apart by entry.type. */
  entrySlices?: { name: string; type: string; targets: string[]; max: string }[];
}
const PROFILES = (constraints as { profiles: Record<string, ProfileRules> }).profiles;
export const CONSTRAINTS_SOURCE = (constraints as { source: string }).source;

type Node = unknown;
/** Children of a node for one path segment; arrays are flattened and choice types ([x]) match any suffix. */
function children(node: Node, seg: string): Node[] {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  const obj = node as Record<string, unknown>;
  const values = seg.endsWith('[x]')
    ? Object.keys(obj).filter((k) => k.startsWith(seg.slice(0, -3)) && /^[A-Z]/.test(k.slice(seg.length - 3))).map((k) => obj[k])
    : [obj[seg]];
  return values.flatMap((v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]));
}
const nodesAt = (root: Node, segs: string[]) => segs.reduce<Node[]>((acc, seg) => acc.flatMap((n) => children(n, seg)), [root]);

/** A fixed value must match exactly; a pattern only has to be contained in the instance. */
function matches(value: unknown, expected: unknown, pattern: boolean): boolean {
  if (expected === null || typeof expected !== 'object') return value === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(value) && expected.every((e) => value.some((v) => matches(v, e, pattern))) && (pattern || value.length === expected.length);
  }
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  return Object.keys(e).every((k) => matches(v[k], e[k], pattern)) && (pattern || Object.keys(v).every((k) => k in e));
}

/** Every Coding in the documents carries system, code and display: the NRCeS profiles require all three wherever they constrain codings. */
function walkCodings(node: Node, path: string, out: Issue[]) {
  if (Array.isArray(node)) return node.forEach((n, i) => walkCodings(n, `${path}[${i}]`, out));
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'coding' && Array.isArray(v)) {
      v.forEach((c: Record<string, unknown>, i) => {
        for (const f of ['system', 'code', 'display']) if (!c?.[f]) out.push({ severity: 'error', path: `${path}.coding[${i}]`, message: `Coding has no ${f}` });
      });
    } else walkCodings(v, `${path}.${k}`, out);
  }
}

export function checkDocument(bundle: Bundle): Issue[] {
  const issues: Issue[] = [];
  const err = (path: string, message: string) => issues.push({ severity: 'error', path, message });
  const byUrl = new Map<string, Resource>();
  for (const [i, e] of (bundle.entry ?? []).entries()) {
    if (!e.fullUrl) err(`Bundle.entry[${i}]`, 'Entry has no fullUrl');
    else if (byUrl.has(e.fullUrl)) err(`Bundle.entry[${i}]`, `Duplicate fullUrl ${e.fullUrl}`);
    else byUrl.set(e.fullUrl, e.resource);
    if (e.fullUrl && e.fullUrl !== `urn:uuid:${e.resource.id}`) err(`Bundle.entry[${i}]`, 'fullUrl does not match the resource id');
  }
  if (bundle.entry?.[0]?.resource.resourceType !== 'Composition') err('Bundle.entry[0]', 'A document bundle must start with its Composition');

  const resources: [string, Resource][] = [['Bundle', bundle as unknown as Resource], ...(bundle.entry ?? []).map((e, i): [string, Resource] => [`Bundle.entry[${i}].resource(${e.resource.resourceType})`, e.resource])];
  for (const [where, r] of resources) {
    const profiles = ((r.meta as { profile?: string[] } | undefined)?.profile ?? []);
    if (!profiles.length && r.resourceType !== 'Bundle') err(where, 'Resource declares no NRCeS profile');
    for (const url of profiles) {
      const rules = PROFILES[url];
      // Profiles we do not carry rules for are not checked here (the official validator does).
      if (!rules) { issues.push({ severity: 'warning', path: where, message: `Profile ${url} is not covered by the pre-check` }); continue; }
      if (rules.type !== r.resourceType) err(where, `Profile ${rules.name} is for ${rules.type}, not ${r.resourceType}`);
      for (const rule of rules.elements) {
        const segs = rule.path.split('.').slice(1);
        const parents = nodesAt(r, segs.slice(0, -1));
        for (const parent of parents) {
          const values = children(parent, segs[segs.length - 1]!);
          if (values.length < rule.min) err(where, `${rule.path} is required (${rules.name})`);
          if (rule.max !== '*' && values.length > Number(rule.max)) err(where, `${rule.path} allows at most ${rule.max} (${rules.name})`);
          if (rule.fixed !== undefined) for (const v of values) if (!matches(v, rule.fixed, !!rule.pattern)) err(where, `${rule.path} must be ${JSON.stringify(rule.fixed)} (${rules.name})`);
          if (rule.targets) {
            for (const v of values) {
              const ref = (v as { reference?: string }).reference;
              if (!ref) continue;
              const target = byUrl.get(ref);
              if (!target) err(where, `${rule.path} points to ${ref}, which is not in the bundle`);
              else if (!rule.targets.includes(target.resourceType)) err(where, `${rule.path} cannot point to a ${target.resourceType} (${rules.name})`);
            }
          }
        }
      }
      if (rules.entrySlices) {
        for (const [i, s] of ((r.section as Record<string, unknown>[] | undefined) ?? []).entries()) {
          const counts = new Map<string, number>();
          for (const e of ((s.entry as { reference: string; type?: string }[] | undefined) ?? [])) {
            const slice = rules.entrySlices.find((x) => x.type === e.type);
            const t = byUrl.get(e.reference)?.resourceType;
            if (!slice) { err(`${where}.section[${i}]`, `Entry type ${e.type ?? '(none)'} is not allowed in ${rules.name}`); continue; }
            if (t && !slice.targets.includes(t)) err(`${where}.section[${i}]`, `Entry of type ${slice.type} points to a ${t}`);
            counts.set(slice.name, (counts.get(slice.name) ?? 0) + 1);
            if (slice.max !== '*' && counts.get(slice.name)! > Number(slice.max)) err(`${where}.section[${i}]`, `At most ${slice.max} ${slice.name} entry allowed`);
          }
        }
      }
      // Section slices: a known section code appears once, with allowed entry types, before any extra section.
      if (rules.sections) {
        const seen = new Set<string>();
        let extra = false;
        for (const [i, s] of ((r.section as Record<string, unknown>[] | undefined) ?? []).entries()) {
          const code = (s.code as { coding?: { code?: string }[] } | undefined)?.coding?.[0]?.code;
          const slice = rules.sections.find((x) => x.code === code);
          if (!slice) { extra = true; continue; }
          if (extra) err(`${where}.section[${i}]`, `Section ${slice.name} must come before sections the profile does not define`);
          if (seen.has(slice.name)) err(`${where}.section[${i}]`, `Section ${slice.name} appears twice`);
          seen.add(slice.name);
          for (const e of ((s.entry as { reference: string }[] | undefined) ?? [])) {
            const t = byUrl.get(e.reference)?.resourceType;
            if (t && !slice.entryTypes.includes(t)) err(`${where}.section[${i}]`, `Section ${slice.name} cannot contain a ${t}`);
          }
        }
      }
    }
  }

  // Composition sections need entries, text or sub-sections (cmp-1), and every reference in the document must resolve.
  const json = JSON.stringify(bundle);
  for (const m of json.matchAll(/"reference":"(urn:uuid:[0-9a-f-]+)"/g)) if (!byUrl.has(m[1]!)) err('Bundle', `Reference ${m[1]} does not resolve inside the document`);
  const comp = bundle.entry?.[0]?.resource as Record<string, unknown> | undefined;
  for (const [i, s] of ((comp?.section as Record<string, unknown>[] | undefined) ?? []).entries()) {
    if (!(s.entry as unknown[] | undefined)?.length && !s.text && !(s.section as unknown[] | undefined)?.length) err(`Composition.section[${i}]`, 'A section needs entries or text');
  }
  for (const m of json.matchAll(/"div":"((?:[^"\\]|\\.)*)"/g)) {
    if (!/^<div\b[^>]*\bxmlns=\\"http:\/\/www\.w3\.org\/1999\/xhtml\\"/.test(m[1]!)) err('Bundle', 'Narrative must be an XHTML div');
  }
  walkCodings(bundle, 'Bundle', issues);
  return issues;
}
