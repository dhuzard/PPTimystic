import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { scoreReview } from '../src/review/score.js';

const dir = 'examples/review-score';
const read = (file: string) => readFileSync(join(dir, file));
const C = read('context.json'), R = read('evaluator/rubric.json'), S = read('submission.json');
const pin = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v));
const fixture = () => ({ c: JSON.parse(C.toString()), r: JSON.parse(R.toString()), s: JSON.parse(S.toString()) });
function score({ c, r, s }: ReturnType<typeof fixture>) {
  const b = bytes(c), k = bytes({ ...r, context_sha256: pin(b) });
  return scoreReview(b, k, pin(k), bytes(s));
}
describe('findings-only structural score', () => {
  it('uses the pinned fixture and YAML review contract, not word matching or approval', () => {
    const f = fixture();
    f.s.findings[0].observation = 'Entirely unrelated prose.';
    const result = scoreReview(C, R, pin(R), Buffer.from(stringify(f.s)));
    expect(result.defects).toEqual({matched:['D1'],pending:[],missed:[]});
    expect(result.metrics.structural_precision.value).toBe(1);
    expect(result.scope).toBe('findings-only-structural');
    expect(result.clean_assessments[0].verdict).toBe('no-change-needed');
    expect(result).not.toHaveProperty('approved');
  });
  it('does not inflate precision by repeating the same correct finding', () => {
    const f = fixture();
    f.s.findings.push(f.s.findings[0], {...f.s.findings[0],slide_ids:['S2']});
    const result = score(f);
    expect(result.findings.map(x=>x.outcome)).toEqual(['matched','duplicate-match','unmatched']);
    expect(result.metrics.structural_precision).toEqual({numerator:1,denominator:2,value:0.5});
    expect(result.metrics.all_emitted_match_rate.denominator).toBe(3);
    expect(result.clean_assessments[0].no_change_with_findings).toBe(true);
  });
  it('leaves competing selectors for adjudication before looking at severity', () => {
    const f = fixture();
    f.r.defects.push({...f.r.defects[0],id:'D2',acceptable_severities:['optional']});
    const result = score(f);
    expect(result.defects).toEqual({matched:[],pending:['D1','D2'],missed:[]});
    expect(result.metrics.structural_precision).toEqual({numerator:0,denominator:0,value:null});
    expect(result.findings[0].reason).toBe('ambiguous-selector');
  });
  it('matches full slide sets without using order or partial overlap', () => {
    const f=fixture(); f.r.clean_slide_ids=[]; f.r.defects[0].selectors[0].slide_ids=['S1','S2'];
    f.s.findings.push({...f.s.findings[0],slide_ids:['S2','S1']});
    expect(score(f).findings.map(x=>x.outcome)).toEqual(['unmatched','matched']);
  });
  it('separates severity disagreement, global findings and missed targets', () => {
    const f=fixture(); f.s.findings[0].severity='optional';
    f.s.findings.push({...f.s.findings[0],slide_ids:[]});
    expect(score(f).findings.map(x=>x.reason)).toEqual(['severity-disagreement','global-finding']);
    expect(score(f).defects.pending).toEqual(['D1']);
    f.s.findings=[];
    expect(score(f).defects.missed).toEqual(['D1']);
    expect(score(f).clean_assessments[0].verdict).toBe('no-change-needed');
    f.r.clean_slide_ids=['S1','S2']; f.r.defects=[]; f.s.slide_assessments=[];
    expect(score(f).metrics.structural_recall_lower_bound.value).toBeNull();
    expect(score(f).clean_assessments[0].verdict).toBe('not-submitted');
  });
  it('refuses a stale revision and changes to either pinned byte stream', () => {
    const f=fixture(); f.s.context_revision='0'.repeat(64);
    expect(()=>score(f)).toThrow(/stale/);
    f.s.context_revision=f.c.revision; f.r.context_revision='0'.repeat(64);
    expect(()=>score(f)).toThrow(/rubric context revision/);
    expect(()=>scoreReview(Buffer.concat([C,Buffer.from(' ')]),R,pin(R),S)).toThrow(/context SHA/);
    expect(()=>scoreReview(C,Buffer.concat([R,Buffer.from(' ')]),pin(R),S)).toThrow(/rubric SHA/);
  });
  it('refuses malformed reviews, unknown/duplicate targets and invalid rubric partitions', () => {
    const edits: ((v: ReturnType<typeof fixture>)=>void)[]=[
      f=>{f.c.next_review_round=2}, f=>{f.c.open_findings=[{}]}, f=>{f.c.to_verify=[{}]},
      f=>{f.s.findings[0].regression_of='REV-001'}, f=>{f.s.findings[0].id='REV-001'},
      f=>{f.s.kind='builder'}, f=>{f.s.agent.role='builder'}, f=>{delete f.s.findings[0].rationale},
      f=>{f.s.findings[0].slide_ids=['S1','S1']}, f=>{f.s.findings[0].slide_ids=['absent']},
      f=>{f.s.rendered_previews_viewed=['absent']}, f=>{f.s.slide_assessments.push(f.s.slide_assessments[0])},
      f=>{f.c.slides.push(f.c.slides[0])}, f=>{f.r.clean_slide_ids=[]}, f=>{f.r.clean_slide_ids.push('S1')},
      f=>{f.r.defects.push(f.r.defects[0])}, f=>{f.r.defects[0].selectors[0].slide_ids=['S1','S1']},
      f=>{f.s.findings[0].object_ids=['not-in-context']}
    ];
    for(const edit of edits){const f=fixture();edit(f);expect(()=>score(f)).toThrow()}
  });
  it('rejects disclaimed source authority or mismatched context metadata', () => {
    const f=fixture();f.c.source_authority={authoritative:false};expect(()=>score(f)).toThrow();
    f.c.source_authority.authoritative=true; f.c.submission={context_revision:'0'.repeat(64)};expect(()=>score(f)).toThrow(/revision/);
  });
  it('requires current named preview evidence for a claimed inspection; never opens a preview', () => {
    const f=fixture();f.s.findings[0].inspected=['rendered-preview'];expect(()=>score(f)).toThrow(/inspection/);
    f.s.rendered_previews_viewed=['S1'];f.c.previews={current:false};expect(()=>score(f)).toThrow(/preview/);
    f.c.previews.current=true;expect(()=>score(f)).toThrow(/preview/);
    f.c.slides[0].preview={image:'opaque-example-path.png'};expect(score(f).counts.unique_matches).toBe(1);
  });
  it('refuses repeated mapping keys in JSON/YAML', () => {
    const dup=Buffer.from(S.toString().replace('"version": 1','"version": 0, "version": 1'));
    expect(()=>scoreReview(C,R,pin(R),dup)).toThrow(/unique/i);
  });
  it('CLI emits byte-stable output; refusal exits nonzero and emits no score', () => {
    const cli=(p:string)=>spawnSync(process.execPath,['--import','tsx','src/cli/score-review.ts','--context',join(dir,'context.json'),'--rubric',join(dir,'evaluator/rubric.json'),'--rubric-sha256',p,'--submission',join(dir,'submission.json')],{encoding:'utf8'});
    const a=cli(pin(R)),b=cli(pin(R));expect(a.status).toBe(0);expect(a.stdout).toBe(b.stdout);
    expect(JSON.parse(a.stdout).submission_sha256).toBe(pin(S));
    const bad=cli('0'.repeat(64));expect(bad.status).not.toBe(0);expect(bad.stdout).toBe('');expect(JSON.parse(bad.stderr).status).toBe('refused');
  });
});
