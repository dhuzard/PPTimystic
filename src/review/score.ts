/** Offline evaluator. Only caller-selected bytes enter this function; referenced paths are inert. */
import { createHash } from 'node:crypto';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { categories, severities, submissionSchema } from './schema.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const contextSchema = z.object({
  protocol: z.literal('pptimistic-review-v1'), revision: digest,
  slides: z.array(z.object({ id, preview: z.object({ image: z.string().min(1) }).optional() })).min(1),
  previews: z.object({ current: z.boolean() }).optional(),
  source_authority: z.object({ authoritative: z.literal(true) }).optional(),
  submission: z.object({ context_revision: digest }).optional(),
  next_review_round: z.literal(1).optional(),
  open_findings: z.array(z.unknown()).max(0).optional(), to_verify: z.array(z.unknown()).max(0).optional(),
  rejected_or_closed: z.array(z.unknown()).max(0).optional(), questions: z.array(z.unknown()).max(0).optional()
});
const rubricSchema = z.strictObject({
  version: z.literal(1), kind: z.literal('findings-only-rubric'), context_sha256: digest,
  context_revision: digest, clean_slide_ids: z.array(id), defects: z.array(z.strictObject({
    id, selectors: z.array(z.strictObject({ category: z.enum(categories), slide_ids: z.array(id).min(1) })).min(1),
    acceptable_severities: z.array(z.enum(severities)).min(1)
  }))
});
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function unique(values: string[], label: string) {
  requireThat(new Set(values).size === values.length, 'duplicate ' + label);
}
function parseBytes(bytes: Buffer, jsonOnly = false): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  // Parse JSON for actual JSON semantics, and use the YAML AST to reject duplicate keys in both formats.
  const json = jsonOnly ? JSON.parse(text) : undefined;
  const doc = parseDocument(text, { uniqueKeys: true });
  requireThat(!doc.errors.length && !doc.warnings.length, 'invalid document: ' + (doc.errors[0]?.message ?? doc.warnings[0]?.message));
  return jsonOnly ? json : doc.toJS({ maxAliasCount: 0 });
}
const key = (cat: string, ids: string[]) => JSON.stringify([cat, [...ids].sort()]);
const fraction = (numerator: number, denominator: number) => ({ numerator, denominator, value: denominator ? numerator / denominator : null });

export function scoreReview(contextBytes: Buffer, rubricBytes: Buffer, rubricPin: string, submissionBytes: Buffer) {
  requireThat(digest.safeParse(rubricPin).success && sha(rubricBytes) === rubricPin, 'rubric SHA-256 mismatch');
  const rubric = rubricSchema.parse(parseBytes(rubricBytes, true));
  requireThat(sha(contextBytes) === rubric.context_sha256, 'context SHA-256 mismatch');
  const context = contextSchema.parse(parseBytes(contextBytes, true));
  requireThat(context.revision === rubric.context_revision, 'rubric context revision mismatch');
  requireThat(!context.submission || context.submission.context_revision === context.revision, 'prepared submission revision mismatch');
  const submission = submissionSchema.parse(parseBytes(submissionBytes));
  requireThat(submission.kind === 'review', 'expected reviewer submission');
  requireThat(submission.context_revision === context.revision, 'stale submission revision');
  requireThat(!submission.verifications.length && !submission.withdraw.length,
    'verification/withdrawal requires a later-round evaluator');
  const ids = context.slides.map(s => s.id);
  unique(ids, 'context slide ID');
  const known = new Set(ids);
  function targets(values: string[], label: string) {
    unique(values, label);
    requireThat(values.every(s => known.has(s)), 'unknown ' + label);
  }
  targets(rubric.clean_slide_ids, 'clean slide ID');
  unique(rubric.defects.map(d => d.id), 'defect ID');
  const clean = new Set(rubric.clean_slide_ids);
  const covered = new Set(clean);
  const selectors = new Map<string, typeof rubric.defects>();
  for (const defect of rubric.defects) {
    unique(defect.acceptable_severities, 'severity in defect ' + defect.id);
    unique(defect.selectors.map(s => key(s.category, s.slide_ids)), 'selector in defect ' + defect.id);
    for (const s of defect.selectors) {
      targets(s.slide_ids, 'selector slide ID');
      for (const slide of s.slide_ids) {
        requireThat(!clean.has(slide), 'slide declared both defective and clean');
        covered.add(slide);
      }
      const k = key(s.category, s.slide_ids);
      selectors.set(k, [...(selectors.get(k) ?? []), defect]);
    }
  }
  requireThat(covered.size === known.size, 'rubric omits context slide(s)');
  targets(submission.rendered_previews_viewed, 'preview slide ID');
  const availablePreviews = new Set(context.previews?.current ? context.slides.filter(s => s.preview).map(s => s.id) : []);
  const viewed = new Set(submission.rendered_previews_viewed);
  requireThat([...viewed].every(s => availablePreviews.has(s)), 'no current declared preview for a viewed slide');
  targets(submission.slide_assessments.map(a => a.slide), 'assessment slide ID');
  for (const q of submission.anticipated_questions) targets(q.slide_ids, 'question slide ID');
  unique(submission.findings.flatMap(f => f.id ? [f.id] : []), 'finding ID');
  const matched = new Set<string>(), pending = new Set<string>();
  const findings = submission.findings.map((f, i) => {
    requireThat(!f.id && !f.regression_of && !f.reopen_reason, 'ledger updates are outside initial-round scoring');
    targets(f.slide_ids, 'finding slide ID');
    if (f.inspected.includes('rendered-preview')) {
      const required = f.slide_ids.length ? f.slide_ids : [...viewed];
      requireThat(required.length && required.every(s => viewed.has(s)), 'rendered inspection without declared current viewed preview');
    }
    unique(f.object_ids, 'object ID');
    // V1 has no object-target rubric, ledger, or complete object inventory. Never guess.
    requireThat(!f.object_ids.length && f.proposed_change.type !== 'object-geometry', 'object-targeted findings not supported in v1');
    const ds = selectors.get(key(f.category, f.slide_ids)) ?? [];
    const candidates = ds.map(d => d.id).sort();
    const reason = !f.slide_ids.length ? 'global-finding' : ds.length > 1 ? 'ambiguous-selector'
      : ds.length && !ds[0].acceptable_severities.includes(f.severity) ? 'severity-disagreement' : null;
    const outcome = reason ? 'adjudication' : !ds.length ? 'unmatched'
      : matched.has(ds[0].id) ? 'duplicate-match' : 'matched';
    if (outcome === 'matched') matched.add(ds[0].id);
    if (outcome === 'adjudication') candidates.forEach(x => pending.add(x));
    return { index: i + 1, outcome, candidates, reason };
  });
  const defects = {
    matched: [...matched].sort(), pending: [...pending].filter(x => !matched.has(x)).sort(),
    missed: rubric.defects.map(d => d.id).filter(x => !matched.has(x) && !pending.has(x)).sort()
  };
  const clean_assessments = [...clean].sort().map(slide => {
    const verdict = submission.slide_assessments.find(a => a.slide === slide)?.verdict ?? 'not-submitted';
    const finding_count = submission.findings.filter(f => f.slide_ids.includes(slide)).length;
    return { slide, verdict, finding_count, no_change_with_findings: verdict === 'no-change-needed' && finding_count > 0 };
  });
  const counts = {
    submitted: findings.length, unique_matches: matched.size, duplicate_matches: findings.filter(f => f.outcome === 'duplicate-match').length,
    adjudications: findings.filter(f => f.outcome === 'adjudication').length, unmatched: findings.filter(f => f.outcome === 'unmatched').length
  };
  return {
    version: 1, status: 'scored', scope: 'findings-only-structural', context_revision: context.revision,
    context_sha256: sha(contextBytes), rubric_sha256: rubricPin, submission_sha256: sha(submissionBytes),
    revision_evaluation: { status: 'not-attempted', clean_slide_edits: null, introduced_errors: null, preservation_failures: null, scope_violations: null },
    interpretation: 'A signature match is not evidence that the finding is scientifically correct.',
    not_assessed: ['semantic-support', 'applied-fixes', 'before/after-revision', 'preservation', 'revision-scope',
      'creator-approval', 'reviewer-independence', 'agent-superiority'],
    findings, defects, counts, clean_assessments, metrics: {
      structural_precision: fraction(matched.size, matched.size + counts.unmatched),
      structural_recall_lower_bound: fraction(matched.size, rubric.defects.length),
      all_emitted_match_rate: fraction(matched.size, findings.length)
    }
  };
}
