import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  AgentFormat,
  applyFixProposal,
  diagnoseSession,
  Diagnosis,
  FixProposal,
  generateFixProposals,
  NormalizedEvent,
  parseSessionContent,
  runDetectors,
  SavingsTracker,
  SessionWatcher,
} from '@unstick/core';

let watcher: SessionWatcher | undefined;
let statusBar: vscode.StatusBarItem | undefined;
let outputChannel: vscode.OutputChannel | undefined;

const sessionEvents = new Map<string, NormalizedEvent[]>();
const alertedKeys = new Set<string>();

async function presentDiagnosisAndApprove(
  diagnosis: Diagnosis,
  proposals: FixProposal[],
  sessionId: string,
  agent: AgentFormat
): Promise<void> {
  const tracker = new SavingsTracker();
  outputChannel?.appendLine(`\n[UNSTICK] ${diagnosis.title} (${(diagnosis.confidence * 100).toFixed(0)}%)`);
  outputChannel?.appendLine(`Cause: ${diagnosis.cause}`);
  outputChannel?.appendLine(`Explanation: ${diagnosis.explanation}`);
  outputChannel?.appendLine(
    `Rough Est. Continuing Waste: ~${diagnosis.estimatedContinuingCostTokens} tokens (~$${diagnosis.estimatedContinuingCostUsd.toFixed(4)})`
  );
  for (const ev of diagnosis.evidence) {
    outputChannel?.appendLine(`  - Turn ${ev.turnIndex}: ${ev.summary}`);
  }

  const choice = await vscode.window.showWarningMessage(
    `Unstick: ${diagnosis.title} (~${diagnosis.estimatedContinuingCostTokens} tokens rough est.)`,
    'Inspect Fix & Diff',
    'Dismiss'
  );

  if (choice !== 'Inspect Fix & Diff') {
    tracker.record({
      sessionId,
      agent,
      cause: diagnosis.cause,
      confidence: diagnosis.confidence,
      accepted: false,
      estimatedTokensSaved: 0,
      estimatedUsdSaved: 0,
    });
    return;
  }

  outputChannel?.show(true);

  const items = proposals.map((p) => ({
    label: p.title,
    description: p.kind,
    detail: p.explanation,
    proposal: p,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select a fix to preview or apply (nothing is changed without approval)',
  });
  if (!picked) return;

  const prop = picked.proposal;
  if (prop.kind === 'file_edit' && prop.diff) {
    const doc = await vscode.workspace.openTextDocument({
      content: prop.diff,
      language: 'diff',
    });
    await vscode.window.showTextDocument(doc, { preview: true });

    const confirm = await vscode.window.showInformationMessage(
      `Apply "${prop.title}" to ${prop.targetFile}? (A backup will be created first)`,
      { modal: true },
      'Approve & Apply'
    );

    if (confirm === 'Approve & Apply') {
      const res = applyFixProposal(prop, { approved: true });
      vscode.window.showInformationMessage(
        `Unstick: Applied fix to ${res.targetFile}${res.backupFile ? ` (backup: ${path.basename(res.backupFile)})` : ''}`
      );
      tracker.record({
        sessionId,
        agent,
        cause: diagnosis.cause,
        confidence: diagnosis.confidence,
        accepted: true,
        fixKind: prop.kind,
        scope: 'future_sessions',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      });
    } else {
      tracker.record({
        sessionId,
        agent,
        cause: diagnosis.cause,
        confidence: diagnosis.confidence,
        accepted: false,
        scope: 'future_sessions',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      });
    }
  } else if (prop.redirectMessage) {
    await vscode.env.clipboard.writeText(prop.redirectMessage);
    vscode.window.showInformationMessage('Unstick: Redirect message copied to clipboard.');
    tracker.record({
      sessionId,
      agent,
      cause: diagnosis.cause,
      confidence: diagnosis.confidence,
      accepted: true,
      fixKind: prop.kind,
      scope: 'current_session',
      estimatedTokensSaved: prop.estimatedTokensSaved,
      estimatedUsdSaved: prop.estimatedUsdSaved,
    });
  } else if (prop.slashCommand) {
    await vscode.env.clipboard.writeText(prop.slashCommand);
    vscode.window.showInformationMessage(`Unstick: Copied "${prop.slashCommand}" to clipboard.`);
    tracker.record({
      sessionId,
      agent,
      cause: diagnosis.cause,
      confidence: diagnosis.confidence,
      accepted: true,
      fixKind: prop.kind,
      scope: 'current_session',
      estimatedTokensSaved: prop.estimatedTokensSaved,
      estimatedUsdSaved: prop.estimatedUsdSaved,
    });
  }
}

function startWatching(): void {
  if (watcher) return;
  const cfg = vscode.workspace.getConfiguration('unstick');
  const minConfidence = cfg.get<number>('minConfidence', 0.72);
  const pollIntervalMs = cfg.get<number>('pollIntervalMs', 1500);

  watcher = new SessionWatcher({ pollIntervalMs, fromBeginning: false });
  watcher.on('events', async (payload: { filePath: string; events: NormalizedEvent[] }) => {
    const existing = sessionEvents.get(payload.filePath) ?? [];
    existing.push(...payload.events);
    sessionEvents.set(payload.filePath, existing);

    if (payload.events.some((e) => e.isFileMutation)) {
      for (const k of Array.from(alertedKeys)) {
        if (k.startsWith(`${payload.filePath}::`)) {
          alertedKeys.delete(k);
        }
      }
    }

    const detections = runDetectors(existing, { minConfidence });
    if (detections.length === 0) return;

    const diagnosis = diagnoseSession(existing, detections);
    if (!diagnosis) return;

    const dedupKey = `${payload.filePath}::${diagnosis.cause}`;
    if (alertedKeys.has(dedupKey)) return;
    alertedKeys.add(dedupKey);

    const agent: AgentFormat = existing[0]?.agent ?? 'claude';
    const cwd =
      existing.find((e) => e.cwd)?.cwd ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.cwd();
    const proposals = generateFixProposals(diagnosis, { cwd, agent });
    await presentDiagnosisAndApprove(
      diagnosis,
      proposals,
      existing[0]?.sessionId ?? path.basename(payload.filePath),
      agent
    );
  });

  watcher.start();
  if (statusBar) {
    statusBar.text = '$(eye) Unstick: Watching';
  }
}

function stopWatching(): void {
  watcher?.stop();
  watcher = undefined;
  if (statusBar) {
    statusBar.text = '$(eye-closed) Unstick: Paused';
  }
}

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('Unstick');
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'unstick.showSavings';
  statusBar.text = '$(eye) Unstick: Watching';
  statusBar.show();

  context.subscriptions.push(
    outputChannel,
    statusBar,
    vscode.commands.registerCommand('unstick.startWatch', () => {
      startWatching();
      vscode.window.showInformationMessage('Unstick: Started watching agent session logs.');
    }),
    vscode.commands.registerCommand('unstick.stopWatch', () => {
      stopWatching();
      vscode.window.showInformationMessage('Unstick: Stopped watching agent session logs.');
    }),
    vscode.commands.registerCommand('unstick.checkFile', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Session Logs': ['jsonl'] },
      });
      if (!picked || picked.length === 0) return;
      const filePath = picked[0].fsPath;
      const content = fs.readFileSync(filePath, 'utf8');
      const { format, events } = parseSessionContent(content, filePath);
      const minConfidence = vscode.workspace
        .getConfiguration('unstick')
        .get<number>('minConfidence', 0.72);
      const detections = runDetectors(events, { minConfidence });
      if (detections.length === 0) {
        vscode.window.showInformationMessage(`Unstick: No stuck loops detected (${events.length} events).`);
        return;
      }
      const diagnosis = diagnoseSession(events, detections);
      if (!diagnosis) return;
      const cwd =
        events.find((e) => e.cwd)?.cwd ??
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
        process.cwd();
      const proposals = generateFixProposals(diagnosis, { cwd, agent: format });
      await presentDiagnosisAndApprove(
        diagnosis,
        proposals,
        events[0]?.sessionId ?? path.basename(filePath),
        format
      );
    }),
    vscode.commands.registerCommand('unstick.showSavings', () => {
      const s = new SavingsTracker().getSummary();
      vscode.window.showInformationMessage(
        `Unstick: ${s.acceptedCount}/${s.totalAlerts} accepted | ${s.futureSessionFixesApplied} future-session fixes | ~${s.estimatedCurrentSessionTokensSaved.toLocaleString()} current-session tokens (rough est.)`
      );
    })
  );

  startWatching();
}

export function deactivate(): void {
  stopWatching();
}
