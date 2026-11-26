# Evaluation

## Synthetic
`npm run replay` runs the 11 fixtures in `eval/fixtures11`. These are hand-written and prove only that the detectors fire on the shapes they were designed for.

## Real sessions (SWE-chat)
Source: SALT-NLP/SWE-chat (ODC-BY 1.0), https://huggingface.co/datasets/SALT-NLP/SWE-chat. Not redistributed here.

- 462 sessions sampled; 436 scored; 1,632 candidate windows.
- 100 windows hand-labelled (seeded sample) over 57 sessions: 91 HEALTHY, 3 STUCK, 3 UNSURE, 3 DISAGREE. With 3 STUCK, a catch rate is not measurable.
- 40 of 170 R1b-suspect windows hand-labelled: 0 STUCK, 2 UNSURE, 38 HEALTHY.
- Labels are frozen at tag `labels-frozen`.
- Replay of `eval/swe-chat/labels.json` with shipped thresholds (`replay-shipped-2026-11-26.txt`): 47 windows could be scored and all 47 had zero parsed tool calls, so the detectors had no input. The resulting 0/3 catch and 0/44 false-positive figures are invalid and must not be cited. In that run 47 windows had no session file and 6 were skipped (UNSURE/DISAGREE); both groups are listed in the output, not scored. Running replay in a fresh checkout now reports more missing windows, because the extracted `spotcheck-sessions/` folder was removed from the repo (only the zip is kept).
- Full history: `docs/learn.md`.

## Known defects: status check

Checked against the current code (commit after Step 6). Nothing in this table was fixed as part of the check. Reproduce with `npm run build && node eval/probe-known-defects.mjs`; the probe prints one line per row. The false-alarm rows use synthetic event sequences and the shipped thresholds, so they show that the detectors fire on those shapes, not how often they fire on real sessions.

| # | Defect | Status | Evidence |
|---|--------|--------|----------|
| 1 | Redaction misses JSON `"password"` key | Not fixed | `{"password": "hunter2hunter2"}` returned unchanged. `env_secret` requires `KEY=value` or `KEY: value`, and the closing quote before `:` breaks the match. |
| 2 | Redaction misses JSON `aws_secret_access_key` key | Not fixed | Same cause: `"aws_secret_access_key": "..."` returned unchanged. |
| 3 | Redaction misses `X-API-Key` header | Not fixed | `X-API-Key: abcd1234efgh5678ijkl` returned unchanged. |
| 4 | Redaction misses `DB_PASS=` | Not fixed | `DB_PASS=correcthorsebattery` returned unchanged. The name list has `PASSWORD` and `PASSWD`, not `PASS`. |
| 5 | Redaction misses `Authorization: Basic` | Not fixed | Only `Bearer` is handled. The base64 credential survives. |
| 6 | Redaction misses `mysql -pSECRET` | Not fixed | `-pS3cretPassw0rd` returned unchanged. |
| 7 | Redaction misses `sshpass -p` | Not fixed | Password returned unchanged. |
| 8 | Redaction misses SendGrid keys | Not fixed | `SG.<id>.<secret>` returned unchanged. |
| 9 | Redaction misses Azure `AccountKey` | Not fixed | Connection string returned unchanged. |
| 10 | DB URL with `@` in the password | Not fixed (partial leak) | `postgres://user:p@ssw0rd@host/app` became `postgres://[REDACTED_USER]:[REDACTED_PASS]@ssw0rd@host/app`. The part of the password after the first `@` survives. |
| 11 | `context_bloat` on two big reads | Not fixed | Two 16,010-char results from reads of different files raise `context_bloat` (cause `truncated_or_unseen_output`). |
| 12 | `repeated_tool_call` on polling | Not fixed | Eight identical `gh run view` calls, with the last result changed to `completed`, raise `repeated_tool_call`. |
| 13 | `wasteful_subagent` on legitimate subagents | Not fixed | Eight subagent tasks with distinct prompts raise `wasteful_subagent`. The detector counts spawns and ignores prompt similarity. |
| 14 | `context_bloat` / `repeated_tool_call` on re-reads | Not fixed | Six reads of one file with no edits raise both. |
| 15 | `grep 'y/N'` read as a pager hang | Not fixed | A grep whose output contains `[y/N]` is diagnosed as `waiting_for_input`. `PAGER_OUTPUT_SIGNALS` matches the output text and never checks the command. |
| 16 | Stale fix content overwrites `settings.json` at apply time | Not fixed | `applyFixProposal` writes `proposal.newContent` unchanged. In the probe, a key added after the proposal was generated is lost. |
| 17 | Watcher skips the first poll of a new file | Not fixed | A file created after start, with 2 lines, yields 0 events on the first poll and 0 on the second. `readIncremental` sets the offset to the current size for any newly discovered file. |
| 18 | Watcher corrupts split multibyte characters | Not fixed | A UTF-8 character split across two polls became `���`. Each chunk is decoded with `toString('utf8')`, with no streaming decoder. |
| 19 | Savings tracking measures nothing | Not fixed | `SavingsTracker.record` stores token and dollar figures supplied by the caller, which come from `continuingTurnsEstimate` (5) times the per-turn estimate. Nothing compares session behaviour before and after a fix. File edits are counted as 0. |
