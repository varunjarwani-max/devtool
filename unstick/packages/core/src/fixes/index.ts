import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentFormat, Diagnosis, FixProposal } from '../types.js';
import { ApplyResult, createUnifiedDiff, writeWithBackup } from './diff.js';

const STOP_RULE_MARKER = '<!-- unstick:stop-rule -->';
const STOP_RULE_BLOCK = `${STOP_RULE_MARKER}
## Stop Rule (Added by Unstick)
If the same command, test, or file edit fails 3 times in a row without progress:
1. STOP retrying immediately.
2. Summarize the exact error and what you tried.
3. Ask the user how to proceed before running more commands.
`;

function safeReadFile(filePath: string): string {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

function buildStopRuleProposal(
  diagnosis: Diagnosis,
  cwd: string,
  agent: AgentFormat
): FixProposal | null {
  const docName = agent === 'codex' ? 'AGENTS.md' : 'CLAUDE.md';
  const targetFile = path.join(cwd, docName);
  const existing = safeReadFile(targetFile);
  if (existing.includes(STOP_RULE_MARKER)) {
    return null;
  }
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n\n' : existing.length > 0 ? '\n' : '';
  const newContent = `${existing}${separator}${STOP_RULE_BLOCK}`;
  const diff = createUnifiedDiff(docName, existing, newContent);

  return {
    id: `fix-stop-rule-${Date.now()}`,
    cause: diagnosis.cause,
    title: `Add a 3-strike stop rule to ${docName}`,
    explanation: `Rough estimate for future sessions: prevents ${agent === 'codex' ? 'Codex' : 'Claude Code'} from burning tokens on repeated failing retries (does not affect the current running session).`,
    kind: 'file_edit',
    targetFile,
    diff,
    newContent,
    estimatedTokensSaved: diagnosis.estimatedContinuingCostTokens,
    estimatedUsdSaved: diagnosis.estimatedContinuingCostUsd,
  };
}

function buildNonInteractiveEnvProposal(
  diagnosis: Diagnosis,
  cwd: string
): FixProposal {
  const relPath = path.join('.claude', 'settings.json');
  const targetFile = path.join(cwd, relPath);
  const exists = fs.existsSync(targetFile);
  const existing = safeReadFile(targetFile);

  let parsed: Record<string, unknown> = {};
  if (exists && existing.trim().length > 0) {
    try {
      const raw = JSON.parse(existing);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Root JSON value is not an object');
      }
      parsed = raw as Record<string, unknown>;
    } catch (err) {
      // Refuse to auto-edit invalid/JSONC settings.json so permissions/hooks are never deleted
      return {
        id: `fix-non-interactive-manual-${Date.now()}`,
        cause: diagnosis.cause,
        title: 'Manual edit required: .claude/settings.json is not strict JSON',
        explanation: `Refusing to auto-edit ${relPath} (${(err as Error).message}). Add "GIT_PAGER": "cat" and "PAGER": "cat" under "env" manually so existing comments, permissions, and hooks are preserved.`,
        kind: 'redirect_message',
        redirectMessage:
          'Add "env": { "GIT_PAGER": "cat", "PAGER": "cat" } to .claude/settings.json manually, and re-run the command with --no-pager or -y.',
        estimatedTokensSaved: 0,
        estimatedUsdSaved: 0,
      };
    }
  }

  const currentEnv =
    parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? { ...(parsed.env as Record<string, unknown>) }
      : {};
  currentEnv.GIT_PAGER = currentEnv.GIT_PAGER ?? 'cat';
  currentEnv.PAGER = currentEnv.PAGER ?? 'cat';

  const updated = { ...parsed, env: currentEnv };
  const newContent = JSON.stringify(updated, null, 2) + '\n';
  const diff = createUnifiedDiff(relPath, existing, newContent);

  return {
    id: `fix-non-interactive-${Date.now()}`,
    cause: diagnosis.cause,
    title: 'Set non-interactive pager env vars in .claude/settings.json',
    explanation:
      'Merges GIT_PAGER=cat and PAGER=cat into .claude/settings.json env while preserving existing permissions and hooks (applies to future sessions).',
    kind: 'file_edit',
    targetFile,
    diff,
    newContent,
    estimatedTokensSaved: diagnosis.estimatedContinuingCostTokens,
    estimatedUsdSaved: diagnosis.estimatedContinuingCostUsd,
  };
}

/**
 * Generates approval-gated fix proposals for a Diagnosis.
 * Nothing is written or modified here.
 */
export function generateFixProposals(
  diagnosis: Diagnosis,
  options: { cwd?: string; agent?: AgentFormat } = {}
): FixProposal[] {
  const cwd = options.cwd ?? process.cwd();
  const agent = options.agent ?? 'claude';
  const proposals: FixProposal[] = [];

  if (diagnosis.cause === 'waiting_for_input') {
    if (agent === 'claude') {
      proposals.push(buildNonInteractiveEnvProposal(diagnosis, cwd));
    }
    const stopRule = buildStopRuleProposal(diagnosis, cwd, agent);
    if (stopRule) proposals.push(stopRule);
    proposals.push({
      id: `fix-redirect-pager-${Date.now()}`,
      cause: diagnosis.cause,
      title: 'Copy-paste redirect message to bypass interactive command',
      explanation: 'Tells the agent to re-run with non-interactive flags (--no-pager, -y, or GIT_PAGER=cat).',
      kind: 'redirect_message',
      redirectMessage:
        'Stop retrying that command as-is. Re-run it non-interactively with GIT_PAGER=cat PAGER=cat (or pass --no-pager / -y) and inspect the output.',
      estimatedTokensSaved: diagnosis.estimatedContinuingCostTokens,
      estimatedUsdSaved: diagnosis.estimatedContinuingCostUsd,
    });
    return proposals;
  }

  if (diagnosis.cause === 'bloated_context' || diagnosis.cause === 'truncated_or_unseen_output') {
    if (agent === 'claude') {
      proposals.push({
        id: `fix-compact-${Date.now()}`,
        cause: diagnosis.cause,
        title: 'Run /compact to shrink context window',
        explanation:
          'Compacts conversation history and drops oversized tool outputs so the agent stops re-reading files and paying per-turn context overhead.',
        kind: 'slash_command',
        slashCommand: '/compact',
        estimatedTokensSaved: Math.round(diagnosis.estimatedContinuingCostTokens * 0.7),
        estimatedUsdSaved: Number((diagnosis.estimatedContinuingCostUsd * 0.7).toFixed(4)),
      });
    }
    proposals.push({
      id: `fix-redirect-targeted-${Date.now()}`,
      cause: diagnosis.cause,
      title: 'Copy-paste redirect message for targeted reads',
      explanation: 'Directs the agent to read only relevant line ranges or grep instead of dumping full outputs.',
      kind: 'redirect_message',
      redirectMessage:
        'Stop reading entire files or dumping full command logs. Use targeted grep/line-range reads (e.g. head/tail/sed -n) on the specific failing section only.',
      estimatedTokensSaved: diagnosis.estimatedContinuingCostTokens,
      estimatedUsdSaved: diagnosis.estimatedContinuingCostUsd,
    });
    return proposals;
  }

  // missing_stop_rule, error_storm, repeated_identical_calls, wasteful_subagent
  const stopRule = buildStopRuleProposal(diagnosis, cwd, agent);
  if (stopRule) {
    proposals.push(stopRule);
  }

  const redirectMsg =
    diagnosis.cause === 'wasteful_subagent'
      ? 'Stop spawning subagents for this step. Complete the check directly in the main session with targeted file reads.'
      : 'Stop repeating the same failing approach. State the exact root cause of the error in 2 sentences and propose a different strategy before running another tool.';

  proposals.push({
    id: `fix-redirect-${Date.now()}`,
    cause: diagnosis.cause,
    title: 'Copy-paste redirect message for the agent',
    explanation: 'Interrupts the current loop and forces the agent to switch strategy or report the blocker.',
    kind: 'redirect_message',
    redirectMessage: redirectMsg,
    estimatedTokensSaved: diagnosis.estimatedContinuingCostTokens,
    estimatedUsdSaved: diagnosis.estimatedContinuingCostUsd,
  });

  return proposals;
}

/**
 * Applies a file_edit FixProposal ONLY if approved === true.
 * Creates a backup of the original file before writing.
 */
export function applyFixProposal(
  proposal: FixProposal,
  approval: { approved: boolean }
): ApplyResult {
  if (!approval.approved) {
    throw new Error('Refusing to apply fix without explicit user approval.');
  }
  if (proposal.kind !== 'file_edit' || !proposal.targetFile || proposal.newContent === undefined) {
    throw new Error(`Fix proposal "${proposal.title}" is not a file_edit proposal.`);
  }
  return writeWithBackup(proposal.targetFile, proposal.newContent);
}
