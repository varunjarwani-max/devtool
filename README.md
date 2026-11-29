# Unstick

Unstick reads the session logs that coding agents write to disk (Claude Code, Codex, Antigravity), looks for patterns that suggest the agent is stuck or burning tokens, and explains what it found with the log lines as evidence. It can propose a fix as a diff, and it only writes a file after you approve. It runs locally, as a CLI and as a VS Code extension.

## Status

This is an early prototype. Here is what has and has not been checked.

**Verified (code runs, tests pass)**
- `npm install`, `npm run build` and `npm test` pass (see `eval/swe-chat/step5-proof.txt` for the raw output of a fresh clone).
- The extension bundle packages into a `.vsix` and loads against a stubbed `vscode` module. It has not been run in a real VS Code or Antigravity host.

**Synthetic only**
- On the 11 hand-written fixtures in `eval/fixtures11` the detectors flag 4 of 4 stuck sessions and 0 of 7 healthy ones. Those fixtures were written to match the detectors, so this shows the detectors fire on the shapes they were built for. It says nothing about real sessions.

**Real sessions: no measurement yet**
- 100 real windows from SWE-chat were hand-labelled: 91 healthy, 3 stuck, 3 unsure, 3 disagreement. With 3 stuck windows, a catch rate cannot be measured, and this repo does not report one.
- `replay eval/swe-chat/labels.json` now runs without crashing, uses the shipped thresholds, and lists labelled windows whose session file is missing instead of failing. Its scores are **invalid**: the parser found no tool calls in any of the 47 session copies it could score, so the detectors had nothing to look at. The output is kept in `eval/swe-chat/replay-shipped-2026-11-26.txt` for the record, and its catch and false-positive numbers should not be quoted. Until the session copies keep their tool calls, there is no real-session result.
- The remaining labelled sessions are not in this repo (see Evaluation).

**Known defects**
- 19 known defects (redaction gaps, detector false alarms, a stale-write risk when applying fixes, two watcher bugs, and savings figures that are estimates) were checked and none is fixed. The list and evidence are in `docs/evaluation.md`; `node eval/probe-known-defects.mjs` reproduces them.

## Features

- Incremental watcher for Claude Code and Codex session logs, plus Antigravity `transcript.jsonl`.
- Detectors: repeated identical tool calls, repeated errors, no file changes over many turns, error storms, context bloat, and wasteful subagent use.
- A diagnosis step that names a likely cause and cites evidence from the log.
- Approval-gated fix proposals: unified-diff file edits (merging `GIT_PAGER`/`PAGER` into strict-JSON `.claude/settings.json` or adding a 3-strike stop rule to `CLAUDE.md`/`AGENTS.md`), `/compact` suggestions, and deterministic copy-paste redirect messages (no LLM required). Files are only changed after explicit approval, with a timestamped `.unstick.bak.*` backup written first.
- A replay harness for scoring the detectors against labelled sessions.
- A local file of rough token and cost estimates (`~/.unstick/savings.jsonl`). These are estimates, not measurements.

## Install and usage

Requires Node.js 18 or later. This is a monorepo with `packages/core`, `packages/cli` and `packages/vscode`.

```bash
npm install
npm run build
npm test
```

```bash
# Watch ~/.claude/projects and ~/.codex/sessions
node packages/cli/dist/src/index.js watch

# Check one saved session (prompts before any file edit)
node packages/cli/dist/src/index.js check path/to/session.jsonl --cwd /path/to/repo

# Replay labelled sessions
node packages/cli/dist/src/index.js replay eval/fixtures11/labels.json

# Show the local savings estimates
node packages/cli/dist/src/index.js savings

# Build the VS Code extension package
npm run package --workspace=packages/vscode
```

## Privacy

- Local-first. Parsing, detection and diagnosis run on your machine. There is no telemetry.
- The optional LLM diagnosis is **off by default**. With `watch --llm` it prints the exact redacted excerpt and asks for confirmation before sending anything. The default provider is the Vercel AI Gateway (`https://ai-gateway.vercel.sh/v1`, OpenAI-compatible). It reads your own key from `AI_GATEWAY_API_KEY` and the model from `AI_GATEWAY_MODEL` (format `provider/model`, no default). Direct Anthropic and OpenAI options remain in the code. Requests are billed to your account.
- Redaction runs before display, export and any LLM call. It covers common key formats (`sk-`, `ghp_`, `AIza`, `AKIA`, `xox`), JWTs, `KEY=value` style secrets, URL passwords, `--password` style flags, `curl -u`, Bearer tokens and PEM private keys. **It has known gaps**: JSON-style `"password"` keys, `X-API-Key`, `DB_PASS=`, `Authorization: Basic`, `mysql -p`, `sshpass -p`, SendGrid and Azure keys leak through, and a URL password containing `@` is only partly redacted. Do not rely on redaction to make logs safe to share until these are fixed.

## Supported tools

| Tool | Status |
| --- | --- |
| Claude Code | Parser covered by unit tests and synthetic fixtures. Not scored on real logs (see Status). |
| Codex | Parser covered by a unit test. Token counting is unverified against real rollouts. |
| Antigravity | Parser covered by a unit test. Untested on real logs. |

## Evaluation

The real-session evaluation uses a sample of the SALT-NLP/SWE-chat dataset (https://huggingface.co/datasets/SALT-NLP/SWE-chat), released under ODC-BY 1.0. Credit: SALT-NLP, "SWE-chat". The session data is not redistributed here; download it from the source. The sampling method, rubric, labels and scripts are in `eval/swe-chat/`, and the reasoning history is in `docs/learn.md`. Labels are frozen at the git tag `labels-frozen`. See `docs/evaluation.md` for numbers and the defect table.

## Roadmap

1. Keep tool calls in the session copies, then re-run replay with the shipped thresholds.
2. Label enough real stuck sessions to measure a catch rate.
3. Fix the redaction gaps, the watcher bugs and the stale-write risk listed in `docs/evaluation.md`.
4. Reduce detector false alarms on polling, re-reads and subagents.
5. Replace the savings estimates with a measurement.
6. Run the extension in a real VS Code host.

## License

MIT, see `LICENSE`.
