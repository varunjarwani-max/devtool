# Unstick

**Unstick** is a local-first tool that watches coding-agent session logs (Claude Code, Codex, and planned Antigravity support), detects when an agent is stuck or wasting tokens, diagnoses the likely root cause with concrete evidence, and proposes fixes with a unified diff preview that **never apply without explicit user approval**.

## Key Properties

- **Local-first & zero telemetry**: Everything runs locally. Nothing leaves your machine unless you explicitly enable the optional LLM diagnosis tier (`--llm`) and confirm sending the redacted excerpt.
- **Zero VS Code dependencies in `@unstick/core`**: Parsing, watching, detection, diagnosis, diffing/backup, redaction, savings tracking, and the replay harness live in `packages/core`.
- **Secret redaction**: API keys (`sk-*`, `sk_live_*`, `ghp_*`, `AIza*`, `AKIA*`, `xox*`), AWS secret keys, bare JWTs, `postgres://`/`mysql://` URL passwords, `--password` flags, `curl -u user:pass`, Bearer tokens, and PEM private key blocks are redacted before display, export, or any optional LLM call.
- **Approval-gated fixes with backup**: Strict-JSON `.claude/settings.json` merges only `GIT_PAGER` and `PAGER` (never `CI=true`, and refuses invalid JSON/JSONC with manual instructions), creates a timestamped `.unstick.bak.*` backup before writing, and writes byte-for-byte what the diff shows.

## Install & Build

Requires Node.js >= 18.0.0.

```bash
npm install
npm run build
npm test
```

## Usage

```bash
# Watch ~/.claude/projects and ~/.codex/sessions incrementally
node packages/cli/dist/src/index.js watch

# Check a saved session JSONL file (prompts before any file edit)
node packages/cli/dist/src/index.js check path/to/session.jsonl --cwd /path/to/repo

# Run the replay evaluation harness against labeled sessions (reports Real vs Synthetic separately)
node packages/cli/dist/src/index.js replay eval/fixtures11/labels.json

# View local token/cost rough estimates (~/.unstick/savings.jsonl)
node packages/cli/dist/src/index.js savings
```

## Replay Evaluation (11 Synthetic Fixtures)

> **Honest disclosure**: All 11 fixtures in `eval/fixtures11/labels.json` are **synthetic** (`origin: "synthetic"`). Real-session evaluation (`origin: "real"`) is **0 sessions** pending real user traces.

| Subset | Sessions | Catch Rate | False-Positive Rate | Cause Accuracy |
| --- | --- | --- | --- | --- |
| Real | 0 | — | — | — |
| Synthetic (11 fixtures) | 11 (4 stuck, 7 healthy) | **100.0%** (4/4) | **0.0%** (0/7) | **75.0%** (3/4) |

## Known Limits & Pending Work

- **Antigravity parser (Step 0)**: Not implemented yet — waiting on a real Antigravity session log sample (never guessed).
- **Codex token-counting fix (Defect 8)**: Waiting on a real Codex rollout `.jsonl` sample to verify cumulative `total_token_usage` vs per-turn usage.
- **Real-session false-positive rate**: Pending ~20 real labelled sessions (`stuck` / `fine`).
- **VS Code Extension (`packages/vscode`)**: Compiles cleanly and includes a `package` script (`vsce package --no-dependencies`), but has not been launched in a live VS Code / Antigravity host or packaged via `vsce` in this offline/headless environment.
- **Optional LLM tier**: Implemented with explicit confirmation and secret redaction, OFF by default, and not tested against live Anthropic/OpenAI endpoints.
