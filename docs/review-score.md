# Did the reviewer flag the seeded problem?

This offline evaluator compares a **first-round reviewer's structured findings** with an independently prepared answer key. Try the two-slide fictional example from the repository root:

```sh
npm run --silent score-review -- --context examples/review-score/context.json --rubric examples/review-score/evaluator/rubric.json --rubric-sha256 cbbf719036d706613ee5cc609a769f5cee203d4a9f451087d6c5c677d31f4e51 --submission examples/review-score/submission.json
```

The example flags an observational slide whose title claims causation and recommends leaving its limitations slide unchanged. Expected: one unique match, no misses, one explicit no-change assessment. This tiny hand-authored context projection and sample answer illustrate the scoring contract; they are **not a benchmark deck, blind result, or evidence of reviewer quality**.

**For a real evaluation:**
1. Prepare a fresh fictional case with `npm run review -- --project NAME --mode prepare`. Freeze the **exact bytes** of its `review/context.json` outside the project. Its raw SHA-256 pins that specific preparation (including timestamp); its internal `revision` identifies the deck state. Do not regenerate the context or normalize line endings between steps. Absence of optional round/history fields is tolerated for compact synthetic fixtures, not proof of an authentic preparation.
2. Before collecting submissions, an evaluator independently records the expected defects, all clean slides and acceptable alternatives in a JSON rubric following the [example](../examples/review-score/evaluator/rubric.json). Select a legitimate rubric and retain its SHA-256 **separately** in a timestamped experiment record. Recomputing a pin from a newly supplied key defeats that protection. Hashes detect substitutions against your pins; they do not prove authorship or prevent collusion.
3. Give the reviewer only the case/context and ordinary review instructions, in a workspace without evaluator keys or reference answers. A public example is not blind. Do not include an answer key in review preparation. Collect the existing v1 `kind: review` JSON/YAML submission, then run the command with the frozen inputs. The evaluator reads only the three named files, writes JSON to stdout and does not consult the project, run providers, follow embedded paths, enter the review ledger, apply changes, or approve delivery. Explicitly non-authoritative contexts and conflicting revision metadata are refused. A claimed preview inspection needs a declared current preview for the named slide; the scorer cannot prove it was viewed. A refusal exits nonzero, writes an error to stderr, and yields **no report**.
4. Save the report with inputs or authorized references. Inspect each candidate against the actual observation, rationale, and evidence. Reviewers can write factually unrelated prose with the correct signature, and can raise genuine issues missing from the answer key.

**What is compared?** A defect may have several acceptable category + exact slide-set selectors. Slide order is irrelevant, but differences in membership matter. Every case slide must appear in some defect selector or be declared clean, never both. Matching against several defects or with an unaccepted severity goes to adjudication; a global finding has no attributable slide and is also unscored. Known pending candidates are reported separately from structurally missed defects. An unmatched finding is **not** automatically a scientific false positive. Object-specific findings and later-round operations are outside v1 and are refused, not silently graded.

| Report field | What it counts |
|---|---|
| Structural precision | Unique matches / (unique matches + unmatched finding occurrences). Duplicate matches and adjudications are excluded. |
| Structural recall, lower bound | Unique matches / all seeded defects, including any pending adjudication. |
| All-emitted match rate | Unique matches / all finding occurrences. Repeated matches never increase the numerator. |
| Clean assessments | Submitted verdict (or explicitly absent), count of findings targeting each clean slide, and a flag for no-change declarations with findings. Not a post-revision preservation check. |

Each fraction exposes its numerator and denominator; zero denominator gives JSON `null`, not a perfect score. A `proposed_change: {type: none}` may correctly flag a defect; it is **not** a fix. Neither a score nor a clean assessment establishes evidence support, applied edits, scope compliance, human sign-off, or that one agent outperforms another. Those require separate evaluation. See [the review workflow](scientific-review.md) and [benchmark epic #14](https://github.com/dhuzard/PPTimystic/issues/14).
