# Architecture

Unstick is an npm workspace with three packages.

| Package | Role |
| --- | --- |
| `packages/core` (`@unstick/core`) | Parsing, watching, detection, diagnosis, redaction, fixes, savings tracking, replay harness. No VS Code dependency. |
| `packages/cli` (`@unstick/cli`) | Command-line entry point (`check`, `replay`, and related commands; see `packages/cli/src/index.ts`). |
| `packages/vscode` (`unstick-vscode`) | VS Code extension, bundled with esbuild into `dist/extension.js` with `@unstick/core` inlined and only `vscode` external. |

## Data flow

1. **Parse** (`core/src/parsers`): Claude Code, Codex rollout and Antigravity `transcript.jsonl` logs are normalized into one event model (`types.ts`).
2. **Watch** (`core/src/watcher.ts`): `SessionWatcher` tails log files incrementally.
3. **Detect** (`core/src/detectors`): `repeatedToolCall`, `repeatedError`, `noFileChanges`, `errorStorm`, `contextBloat`, `wastefulSubagent`, combined by `runDetectors`. Thresholds live in `DetectorThresholds` (`types.ts`).
4. **Diagnose** (`core/src/diagnosis`): maps detections to a cause with evidence. The optional LLM tier (`llmTier.ts`) is off by default and needs explicit confirmation after showing a redacted excerpt.
5. **Fix** (`core/src/fixes`): builds approval-gated proposals—unified-diff file edits (`.claude/settings.json` pager env vars, `CLAUDE.md`/`AGENTS.md` stop rules), `/compact` slash commands, and deterministic copy-paste redirect messages. Nothing is applied without explicit user approval; a backup is made on apply.
6. **Track** (`core/src/tracker/savings.ts`): records estimated savings to `~/.unstick/savings.jsonl`.
7. **Replay** (`core/src/replay/harness.ts`): runs the detectors and diagnosis over labelled sessions and reports TP/FP/TN/FN, split by real and synthetic origin.

## Redaction

`core/src/redact.ts` masks secrets before any text is shown in an excerpt or sent to an LLM. Known gaps are listed in `docs/evaluation.md`.

## Eval data

- `eval/fixtures11`: 11 synthetic fixtures with `labels.json`.
- `eval/sessions` plus `eval/labels.json`: synthetic Claude and Codex sessions.
- `eval/swe-chat`: real-session evaluation material (rubric, scripts, labels). See its README for data provenance.
