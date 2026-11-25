# Learn

## Current workspace
- Repository: `varunjarwani-max/devtool`
- Active branch: `v0/swe-chat-eval` (not `main`)
- Keep all upcoming edits on this branch unless instructed otherwise.

## Project summary
- **Unstick** is a local-first tool for detecting and diagnosing coding-agent sessions that appear stuck or wasteful.
- The repository includes a core package for parsing, detection, diagnosis, redaction, fixes, and replay evaluation; a CLI package; and a VS Code extension.
- Proposed file changes require explicit user approval. Optional LLM diagnosis is off by default and uses redacted excerpts.
- Current project details, setup, evaluation results, and known limits are documented in `README.md` and `unstick/README.md`.

## Work completed in this chat
- Confirmed the workspace checkout is on `v0/swe-chat-eval`, tracking `origin/v0/swe-chat-eval`.
- Added this file as a running project/work summary. Update it after completed work and when nearing the end of the available work budget, as requested.
- Initial setup made no application code changes.

## 2026-11-25 — SWE-chat sample preparation
- `sample.py` output: random=372, targeted=90, downloaded=462; Claude 200/0 missing, Codex 170/0, Gemini 92/0.
- `prepare.mjs`: 462 OK; Gemini adapter handled 90 with no drops; 2 Gemini metadata sessions were Claude format; 0 malformed lines; first-pass redacted 10,917 JSON string values.
- `redact2.py`: completed 462 unique sessions (301 existing outputs reused, 161 resumed); progress log ended `scanned 462/462`; 462 valid outputs in `/tmp/swe/redacted`.
- Masked occurrences by type: Base64 high entropy 15,562,393; secret keyword 702; IBM Cloud IAM 155; private key 10; AWS access key 3; basic auth 2 (total 15,563,265).
- Total elapsed from first second-pass attempt: 35m35s; resumed 161-session run took 11m41s. No labels or Unstick runs/tests were performed.
- Unverified: the interrupted earlier run did not write its report, so unique detector-hit totals for the 301 reused sessions are unavailable; counts above are masked occurrences, not unique secrets. Hex high-entropy hits are intentionally not masked.
- No repository scripts were changed; the temporary resume runner was removed.

## 2026-11-25 — Pre-label review
- `redact2.py` scanned `/tmp/swe/stage1` (first-pass output), not raw sessions; its private-key (10), AWS-key (3), and basic-auth (2) masks are first-pass misses.
- The current workspace no longer has `/tmp/swe/stage1` or `/tmp/swe/redacted`; per-session counts and exact hit shapes cannot be verified from remaining files.
- The restricted labelling copy and 5-session readability check are blocked until those outputs are restored. Do not run Unstick to recreate them.

## 2026-11-25 — Window labelling (Unstick not run, no Unstick output read)
- Rebuilt the lost data from `sample.json` (462 downloaded; `prepare.mjs` gave handled=90, 10,917 redactions, as before), then `labelling_copy.py` (restricted second pass, 88 s). Masked: keyword 699, IBM IAM 140, AWS 3, basic auth 2, private key 1; the last three are all false positives (base64 image data, a doc example, a UI placeholder), so no real secret was missed.
- 436 sessions scored, 1,632 candidate windows: 1,242 rule-HEALTHY, 170 R1b-suspect (not labelled), 220 manual. Labelled a seeded 100 of the 220 (seed 20261124); 120 manual windows unlabelled (cap).
- Result: 91 HEALTHY, 3 STUCK, 3 UNSURE, 3 DISAGREE (passes agree on 97/100, same labeller). Outputs: `eval/swe-chat/labels.json`, `spotcheck.md`.
- Rule bug: R1b treats random Codex `Chunk ID`/wall time as "outputs differ", so 170 of 322 R1b windows (47 sessions) are not really changing, e.g. 195 empty polls of a 2 h cargo-mutants run. They need hand labels before scoring.
- Candidates are mostly CI/subagent polling; real loops were rare (3 of 100), so expect a small STUCK set.
