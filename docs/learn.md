# Learn

## Repository
- `varunjarwani-max/devtool`. Layout was flattened in the `restructure` work (2026-11-26); older entries below that say `eval/...` now mean `eval/...`.
- Frozen label commit: tag `labels-frozen` (`42f5d04`).

## Project summary
- **Unstick** is a local-first tool for detecting and diagnosing coding-agent sessions that appear stuck or wasteful.
- The repository includes a core package for parsing, detection, diagnosis, redaction, fixes, and replay evaluation; a CLI package; and a VS Code extension.
- Proposed file changes require explicit user approval. Optional LLM diagnosis is off by default and uses redacted excerpts.
- Current project details, setup, evaluation results, and known limits are documented in `README.md` and `docs/`.

## Notes
- This file is a running work log. Update it after completed work.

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

## 2026-11-25 — Hand labels for R1b-suspect windows (Unstick not run, no Unstick output read)
- Sampled 40 of the 170 `r1b_rule_suspect_not_labelled` windows (`random.Random(20261124)` shuffle of sorted ids; 26 sessions). Read redacted sessions with Chunk ID, wall time, and timestamps stripped before judging "outputs change". Labels and quoted evidence: `eval/swe-chat/r1b_labels.json`.
- Result: **0 STUCK, 2 UNSURE, 38 HEALTHY.** The R1b rule's HEALTHY call was right for 38/40.
- Most windows are CI or cargo-mutants polling that finishes (e.g. 58 empty polls, then `124 mutants tested in 61m`), plus `git status` repeats between other work.
- UNSURE: `019e6062-df8#3` (about 5 min silent `npm run build`, then a different command) and `019e5d7f-a55#15` (47 empty mutants polls, file count 105 to 131, then Ctrl-C and `kill`).
- Convention kept from earlier: empty polls that end in completion are HEALTHY; literal rule-1 repeats on a legitimately long job are not STUCK. A detector that alerts on these is a false alarm.
- Caveat: one labeller, n=40; 0/40 STUCK only bounds the 170 at about 7% (rule of three), so score them as HEALTHY with that uncertainty, not as proven.

## 2026-11-25 — Spot-check package
- Rebuilt redacted copies for all 25 listed sessions: `prepare.mjs` handled 11 Claude and 14 Codex sessions (2,376 changed JSON string values); `labelling_copy.py` reported 37 IBM IAM, 101 keyword, and 1 AWS-key mask.
- Trimmed to each review window plus 10 lines on both sides; saved 25 original-line offsets and copied `spotcheck.md`. JSONL bytes: 273,102,080 before, 11,177,168 after; all 25 ranges and JSON records validated.
- `redact2.py` first reported 33,438 Base64-entropy and 9,663 Hex-entropy detections; high-entropy candidates were masked as `[REDACTED]` (benign identifiers may be among these). Final scan: 25 sessions, zero hits.
- Created `spotcheck-sessions.zip`; `unzip -t` passed (25 JSONL, 25 offsets, index). No labels or scripts changed; Unstick was not run.
- Unverified: semantic label correctness was not re-reviewed; no Unstick tests were run.

## 2026-11-25 — Read-only tool-call integrity audit
- No raw, stage1, labelling, or redacted temp directories were present; historical per-stage counts cannot be recovered without rerunning preparation (not done).
- Current spotcheck files: Codex marker=26,268, function_call=0, exec_command=0; Claude marker=7,177, function_call=0, exec_command=0, Bash=9.
- `prepare.mjs`, `redact2.py`, and `labelling_copy.py` do not emit the literal `[[REDACTED]]`; source data is the only evidenced origin. The scripts do emit other redaction forms.
- Labels were made from `/tmp/swe/labelling` (prior run note); labelling_copy explicitly excludes Base64/Hex entropy masks. Prior spotcheck note says redaction2 masked Base64/Hex before spotcheck packaging.
- Replay resolves `entry.file` relative to the labels JSON directory; current `labels.json` references sibling session files, which are absent, while copies are under `spotcheck-sessions/`.
- Minimal repair (not applied): source replay files from the labelling copy and exclude entropy masking on structural/tool-call fields; point replay entries at those intact files. No labels, scripts, or Unstick runs changed in this audit.

## 2026-11-25 — Shipped-threshold replay attempt
- Ran `node packages/cli/dist/src/index.js replay eval/swe-chat/labels.json` with shipped defaults; exited 1: `TypeError: entries is not iterable` at `runReplayHarness`.
- The frozen `labels.json` is a window-label object, while the replay harness expects an array; no conversion or workaround was applied.
- 100 labelled windows span 57 sessions; only 22 corresponding files are present in `spotcheck-sessions/` (35 missing). No detections or metrics were produced; no detector thresholds changed.
- Raw stdout/stderr and exit code: `eval/swe-chat/unstick-shipped-replay-2026-11-25.txt`.

## 2026-11-26 — Direct raw-session integrity check
- Downloaded the two requested JSONL transcripts directly from SALT-NLP/SWE-chat using HF_TOKEN for authorization; token was not printed, saved, or logged. No repository scripts were used.
- Overall: RAW IS INTACT (`[[REDACTED]]` occurrences: 0 in both files).
- Codex `019e62d1-25a9-7283-8cf9-61de47bbab25`: 2,097 lines; `function_call` 874; `exec_command` 220; first-five-line `type` and `timestamp` keys intact: yes.
- Claude `01bdfe47-aa15-42ed-bb6a-71aedb7e8063`: 1,700 lines; `Bash` 242; `tool_use` 1,663; first-five-line `type` and `timestamp` keys intact: no.
