#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  AgentFormat,
  applyFixProposal,
  DEFAULT_LLM_CONFIG,
  diagnoseSession,
  Diagnosis,
  FixProposal,
  generateFixProposals,
  NormalizedEvent,
  parseSessionContent,
  prepareLlmDiagnosisPayload,
  ReplaySubsetMetrics,
  runDetectors,
  runOptionalLlmDiagnosis,
  runReplayHarness,
  SavingsTracker,
  SessionWatcher,
} from '@unstick/core';

function printHelp(): void {
  console.log(`unstick — Local-first coding-agent loop detector & approval-gated fixer

Usage:
  unstick watch [--path <dirOrFile>] [--min-confidence 0.72] [--poll 1500] [--llm]
  unstick check <session.jsonl> [--cwd <dir>] [--min-confidence 0.72] [--yes]
  unstick replay <labels.json> [--min-confidence 0.72] [--sessions-dir <dir>]
  unstick savings
`);
}

function formatDiagnosis(diagnosis: Diagnosis, proposals: FixProposal[]): string {
  const lines: string[] = [];
  lines.push(`\n[UNSTICK ALERT] ${diagnosis.title}`);
  lines.push(`  Cause:      ${diagnosis.cause} (confidence: ${(diagnosis.confidence * 100).toFixed(0)}%)`);
  lines.push(`  Why:        ${diagnosis.explanation}`);
  lines.push(
    `  Rough Est.: ~${diagnosis.estimatedContinuingCostTokens.toLocaleString()} tokens (~$${diagnosis.estimatedContinuingCostUsd.toFixed(4)}) if continuing 5 more turns`
  );
  lines.push(`  Note:       ${diagnosis.costNote}`);
  lines.push('  Evidence:');
  for (const ev of diagnosis.evidence) {
    lines.push(`    - Turn ${ev.turnIndex} (line ${ev.lineNumber}): ${ev.summary}${ev.snippet ? ` | ${ev.snippet}` : ''}`);
  }
  lines.push('  Proposed Fixes:');
  proposals.forEach((p, idx) => {
    lines.push(`    [${idx + 1}] ${p.title} (${p.kind})`);
    lines.push(`        ${p.explanation}`);
    if (p.diff) {
      lines.push('        --- Diff Preview ---');
      for (const dLine of p.diff.split('\n')) {
        lines.push(`        ${dLine}`);
      }
    }
    if (p.redirectMessage) {
      lines.push(`        Redirect message: "${p.redirectMessage}"`);
    }
    if (p.slashCommand) {
      lines.push(`        Run in agent: ${p.slashCommand}`);
    }
  });
  return lines.join('\n');
}

async function promptYesNo(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input, output });
  try {
    const ans = await rl.question(`${question} [y/N]: `);
    return ans.trim().toLowerCase() === 'y' || ans.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

async function handleCheck(args: string[]): Promise<number> {
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Error: missing <session.jsonl> path.');
    return 1;
  }
  const absFile = path.resolve(file);
  if (!fs.existsSync(absFile)) {
    console.error(`Error: file not found: ${absFile}`);
    return 1;
  }

  const cwdIdx = args.indexOf('--cwd');
  const cwd = cwdIdx >= 0 && args[cwdIdx + 1] ? path.resolve(args[cwdIdx + 1]) : process.cwd();
  const minConfIdx = args.indexOf('--min-confidence');
  const minConfidence = minConfIdx >= 0 && args[minConfIdx + 1] ? Number(args[minConfIdx + 1]) : undefined;
  const autoYes = args.includes('--yes');

  const content = fs.readFileSync(absFile, 'utf8');
  const { format, events } = parseSessionContent(content, absFile);
  const detections = runDetectors(events, minConfidence !== undefined ? { minConfidence } : {});

  if (detections.length === 0) {
    console.log(`OK (${format}, ${events.length} events): no high-confidence stuck loops detected.`);
    return 0;
  }

  const diagnosis = diagnoseSession(events, detections);
  if (!diagnosis) return 0;

  const proposals = generateFixProposals(diagnosis, { cwd, agent: format });
  console.log(formatDiagnosis(diagnosis, proposals));

  const tracker = new SavingsTracker();
  const fileProposal = proposals.find((p: FixProposal) => p.kind === 'file_edit');
  if (fileProposal) {
    const approved = autoYes ? true : await promptYesNo(`\nApply fix "${fileProposal.title}"?`);
    if (approved) {
      const res = applyFixProposal(fileProposal, { approved: true });
      console.log(`Applied to ${res.targetFile}${res.backupFile ? ` (backup: ${res.backupFile})` : ''}`);
      tracker.record({
        sessionId: events[0]?.sessionId ?? path.basename(absFile),
        agent: format,
        cause: diagnosis.cause,
        confidence: diagnosis.confidence,
        accepted: true,
        fixKind: fileProposal.kind,
        scope: 'future_sessions',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      });
    } else {
      console.log('No files modified.');
      tracker.record({
        sessionId: events[0]?.sessionId ?? path.basename(absFile),
        agent: format,
        cause: diagnosis.cause,
        confidence: diagnosis.confidence,
        accepted: false,
        scope: 'future_sessions',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      });
    }
  }
  return 0;
}

function formatSubset(label: string, m: ReplaySubsetMetrics): void {
  if (m.totalSessions === 0) {
    console.log(`  ${label}: 0 sessions`);
    return;
  }
  console.log(
    `  ${label}: ${m.totalSessions} sessions (${m.stuckSessions} stuck, ${m.healthySessions} healthy) | ` +
      `Catch=${(m.catchRate * 100).toFixed(1)}% (${m.truePositives}/${m.stuckSessions}) | ` +
      `FP=${(m.falsePositiveRate * 100).toFixed(1)}% (${m.falsePositives}/${m.healthySessions}) | ` +
      `CauseAcc=${(m.causeAccuracy * 100).toFixed(1)}%`
  );
}

function handleReplay(args: string[]): number {
  const labelsFile = args.find((a) => !a.startsWith('--'));
  if (!labelsFile) {
    console.error('Error: missing <labels.json> path.');
    return 1;
  }
  const minConfIdx = args.indexOf('--min-confidence');
  const minConfidence = minConfIdx >= 0 && args[minConfIdx + 1] ? Number(args[minConfIdx + 1]) : undefined;

  const sdIdx = args.indexOf('--sessions-dir');
  const sessionsDir = sdIdx >= 0 ? args[sdIdx + 1] : undefined;

  const report = runReplayHarness(labelsFile, minConfidence !== undefined ? { minConfidence } : {}, { sessionsDir });
  console.log('\n=== Unstick Replay Evaluation ===');
  formatSubset('Real     ', report.realMetrics);
  formatSubset('Synthetic', report.syntheticMetrics);
  formatSubset('Combined ', report);
  console.log('\nPer-session breakdown:');
  for (const r of report.results) {
    console.log(
      `  [${r.outcome}] ${r.id} (${r.origin}) | label=${r.label} predicted=${r.predicted}` +
        (r.detectedCause ? ` cause=${r.detectedCause}` : '') +
        (r.confidence ? ` conf=${r.confidence.toFixed(2)}` : '')
    );
  }
  console.log(`\nMissing session files (not scored): ${report.missing.length}`);
  for (const m of report.missing) console.log(`  [MISSING] ${m.id} -> ${m.file}`);
  console.log(`Skipped entries (not scored): ${report.skipped.length}`);
  console.log(`Scored entries with zero parsed tool_call events: ${report.noToolCallEntries.length}`);
  for (const id of report.noToolCallEntries) console.log(`  [NO TOOL CALLS] ${id}`);
  return 0;
}

function handleSavings(): number {
  const summary = new SavingsTracker().getSummary();
  console.log('\n=== Unstick Savings Summary ===');
  console.log(`Total Alerts:                   ${summary.totalAlerts}`);
  console.log(`Accepted:                       ${summary.acceptedCount}`);
  console.log(`Rejected:                       ${summary.rejectedCount}`);
  console.log(`Acceptance Rate:                ${(summary.acceptanceRate * 100).toFixed(1)}%`);
  console.log(`Future-Session Fixes Applied:   ${summary.futureSessionFixesApplied}`);
  console.log(`Est. Current-Session Tokens:    ~${summary.estimatedCurrentSessionTokensSaved.toLocaleString()}`);
  console.log(`Est. Current-Session USD:       ~$${summary.estimatedCurrentSessionUsdSaved.toFixed(4)}`);
  console.log(`Note: ${summary.note}`);
  return 0;
}

async function handleWatch(args: string[]): Promise<number> {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--path' && args[i + 1]) {
      paths.push(path.resolve(args[i + 1]));
      i += 1;
    }
  }
  const pollIdx = args.indexOf('--poll');
  const pollIntervalMs = pollIdx >= 0 && args[pollIdx + 1] ? Number(args[pollIdx + 1]) : 1500;
  const minConfIdx = args.indexOf('--min-confidence');
  const minConfidence = minConfIdx >= 0 && args[minConfIdx + 1] ? Number(args[minConfIdx + 1]) : undefined;
  const llmEnabled = args.includes('--llm');

  const sessionEvents = new Map<string, NormalizedEvent[]>();
  const alertedKeys = new Set<string>();
  const tracker = new SavingsTracker();

  const watcher = new SessionWatcher({ paths, pollIntervalMs, fromBeginning: false });
  console.log(`Watching session logs (${paths.length > 0 ? paths.join(', ') : '~/.claude/projects & ~/.codex/sessions'})... Press Ctrl+C to stop.`);

  watcher.on('events', async (payload: { filePath: string; events: NormalizedEvent[] }) => {
    const existing = sessionEvents.get(payload.filePath) ?? [];
    existing.push(...payload.events);
    sessionEvents.set(payload.filePath, existing);

    // Clear deduplication for this file if the agent made a new file mutation
    if (payload.events.some((e) => e.isFileMutation)) {
      for (const k of Array.from(alertedKeys)) {
        if (k.startsWith(`${payload.filePath}::`)) {
          alertedKeys.delete(k);
        }
      }
    }

    const detections = runDetectors(existing, minConfidence !== undefined ? { minConfidence } : {});
    if (detections.length === 0) return;

    const diagnosis = diagnoseSession(existing, detections);
    if (!diagnosis) return;

    const dedupKey = `${payload.filePath}::${diagnosis.cause}`;
    if (alertedKeys.has(dedupKey)) return;
    alertedKeys.add(dedupKey);

    const agent: AgentFormat = existing[0]?.agent ?? 'claude';
    const cwd = existing.find((e) => e.cwd)?.cwd ?? process.cwd();
    const proposals = generateFixProposals(diagnosis, { cwd, agent });
    console.log(formatDiagnosis(diagnosis, proposals));

    if (llmEnabled) {
      const llmConfig = { ...DEFAULT_LLM_CONFIG, enabled: true };
      const llmPayload = prepareLlmDiagnosisPayload(existing, detections, llmConfig);
      console.log('\n--- Redacted Excerpt for Optional LLM Diagnosis ---');
      console.log(llmPayload.excerpt);
      if (!llmPayload.model) console.error('LLM diagnosis skipped: no model set. Set AI_GATEWAY_MODEL (provider/model). Nothing was sent.');
      const ok = !!llmPayload.model && await promptYesNo(`Send ${llmPayload.byteLength} bytes to ${llmPayload.provider} (${llmPayload.model})?`);
      if (ok) {
        try {
          const llmText = await runOptionalLlmDiagnosis(llmPayload, llmConfig, true);
          console.log(`\n[LLM Diagnosis]: ${llmText}`);
        } catch (err) {
          console.error(`LLM diagnosis failed: ${(err as Error).message}`);
        }
      }
    }

    const fileProposal = proposals.find((p: FixProposal) => p.kind === 'file_edit');
    if (fileProposal) {
      const approved = await promptYesNo(`\nApply fix "${fileProposal.title}"?`);
      if (approved) {
        const res = applyFixProposal(fileProposal, { approved: true });
        console.log(`Applied to ${res.targetFile}${res.backupFile ? ` (backup: ${res.backupFile})` : ''}`);
      }
      tracker.record({
        sessionId: existing[0]?.sessionId ?? path.basename(payload.filePath),
        agent,
        cause: diagnosis.cause,
        confidence: diagnosis.confidence,
        accepted: approved,
        fixKind: approved ? fileProposal.kind : undefined,
        scope: 'future_sessions',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      });
    }
  });

  watcher.start();
  await new Promise(() => {
    // Keep alive until SIGINT
  });
  return 0;
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }
  if (cmd === 'check') {
    process.exit(await handleCheck(rest));
  } else if (cmd === 'replay') {
    process.exit(handleReplay(rest));
  } else if (cmd === 'savings') {
    process.exit(handleSavings());
  } else if (cmd === 'watch') {
    process.exit(await handleWatch(rest));
  } else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
