# Unstick

**Unstick** is a local-first tool that watches coding-agent session logs (Claude Code, Codex, and Antigravity `transcript.jsonl`), detects when an agent is stuck or wasting tokens, diagnoses the likely root cause with concrete evidence, and proposes fixes with a unified diff preview that **never apply without explicit user approval**.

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

- **Antigravity parser**: Implemented (`packages/core/src/parsers/antigravity.ts`, handles USER_INPUT, PLANNER_RESPONSE, GENERIC, ERROR_MESSAGE) and covered by a unit test. Not yet validated against a fresh set of real Antigravity logs.
- **Codex token-counting fix (Defect 8)**: Waiting on a real Codex rollout `.jsonl` sample to verify cumulative `total_token_usage` vs per-turn usage.
- **Real-session false-positive rate**: Pending ~20 real labelled sessions (`stuck` / `fine`).
- **VS Code Extension (`packages/vscode`)**: Bundled with esbuild into a single CommonJS file (`dist/extension.js`) with `@unstick/core` inlined and only `vscode` external. `npm run package --workspace=packages/vscode` produces a self-contained `.vsix`, which was unpacked into an empty directory and activated with a stubbed `vscode` module (all 4 commands registered). It has not been launched in a live VS Code or Antigravity host.

## License

MIT, see `LICENSE`. The evaluation in `eval/swe-chat/` uses the SALT-NLP/SWE-chat dataset (ODC-BY 1.0). Credit: SALT-NLP, "SWE-chat", https://huggingface.co/datasets/SALT-NLP/SWE-chat.
- **Optional LLM tier**: Defaults to Hugging Face Inference Providers using `HUGGINGFACE_ACCESS_TOKEN` and the OpenAI-compatible router; set `HUGGINGFACE_MODEL` to override the default. It is OFF by default, requires confirmation after showing a redacted excerpt, and sends requests directly to Hugging Face (not Vercel AI Gateway). Usage may incur Hugging Face or its selected inference provider's charges. Anthropic and OpenAI direct API options remain available.
