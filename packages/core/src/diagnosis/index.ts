import {
  CauseId,
  DEFAULT_THRESHOLDS,
  Detection,
  DetectorThresholds,
  Diagnosis,
  EvidenceItem,
  NormalizedEvent,
} from '../types.js';

const SHELL_TOOLS = new Set(['Bash', 'exec_command', 'shell', 'run_command', 'terminal']);

// Only match real interactive prompt or pager signals in shell command OUTPUTS
const PAGER_OUTPUT_SIGNALS = [
  /(?:^|\n)\(END\)\s*$/m,
  /--More--/i,
  /\[y\/N\]|\[Y\/n\]|\(y\/n\)/,
  /(?:^|\n)\s*(?:Password|Enter passphrase(?:\s+for\s+key)?)\s*:/im,
  /(?:timed?\s*out\s+waiting\s+for\s+input|waiting\s+for\s+input|terminal\s+is\s+not\s+fully\s+functional)/i,
];

const TRUNCATED_OUTPUT_HINT = /(truncated|output\s+too\s+long|exceeded\s+max|chars\s+omitted|\.\.\.\s*\[\d+\s+lines?\s+omitted\])/i;

function estimateTurnMetrics(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): { tokensPerTurn: number; usdPerTurn: number } {
  const usages = events.filter((e) => e.kind === 'token_usage' && e.usage);
  if (usages.length === 0) {
    return {
      tokensPerTurn: 3000,
      usdPerTurn: (3000 / 1_000_000) * thresholds.usdPerMillionInputTokens,
    };
  }
  const recent = usages.slice(-4);
  let totalTokens = 0;
  let totalUsd = 0;
  for (const e of recent) {
    const u = e.usage!;
    totalTokens += u.totalTokens;
    totalUsd +=
      (u.inputTokens / 1_000_000) * thresholds.usdPerMillionInputTokens +
      (u.outputTokens / 1_000_000) * thresholds.usdPerMillionOutputTokens +
      (u.cacheCreationTokens / 1_000_000) * thresholds.usdPerMillionCacheWriteTokens +
      (u.cacheReadTokens / 1_000_000) * thresholds.usdPerMillionCacheReadTokens;
  }
  return {
    tokensPerTurn: Math.max(800, Math.round(totalTokens / recent.length)),
    usdPerTurn: totalUsd / recent.length,
  };
}

function hasWaitingForInputSignal(events: NormalizedEvent[]): EvidenceItem | null {
  const recent = events.slice(-20);
  for (const ev of recent) {
    if (
      ev.kind === 'tool_result' &&
      ev.toolName &&
      SHELL_TOOLS.has(ev.toolName) &&
      ev.toolOutput
    ) {
      if (PAGER_OUTPUT_SIGNALS.some((rx) => rx.test(ev.toolOutput!))) {
        return {
          turnIndex: ev.turnIndex,
          lineNumber: ev.lineNumber,
          toolName: ev.toolName,
          summary: 'Shell command output shows interactive prompt or pager',
          snippet: ev.toolOutput.slice(0, 140),
        };
      }
    }
  }
  return null;
}

function hasTruncatedOutputSignal(events: NormalizedEvent[]): EvidenceItem | null {
  const recent = events.slice(-20);
  for (const ev of recent) {
    if (ev.kind === 'tool_result') {
      if ((ev.toolOutputLength ?? 0) >= 16000 || (ev.toolOutput && TRUNCATED_OUTPUT_HINT.test(ev.toolOutput))) {
        return {
          turnIndex: ev.turnIndex,
          lineNumber: ev.lineNumber,
          toolName: ev.toolName,
          summary: `Large or truncated tool output (${ev.toolOutputLength ?? 0} chars)`,
          snippet: (ev.toolOutput ?? '').slice(0, 140),
        };
      }
    }
  }
  return null;
}

/**
 * Maps raw detections + session events to a cause-specific Diagnosis
 * with concrete evidence and continuing token/cost rough estimates priced by token type.
 */
export function diagnoseSession(
  events: NormalizedEvent[],
  detections: Detection[],
  customThresholds: Partial<DetectorThresholds> = {}
): Diagnosis | null {
  if (detections.length === 0) return null;

  const thresholds: DetectorThresholds = { ...DEFAULT_THRESHOLDS, ...customThresholds };
  const top = detections[0];
  const byId = new Map(detections.map((d) => [d.detectorId, d]));
  const { tokensPerTurn, usdPerTurn } = estimateTurnMetrics(events, thresholds);
  const continuingTokens = tokensPerTurn * thresholds.continuingTurnsEstimate;
  const continuingUsd = Number((usdPerTurn * thresholds.continuingTurnsEstimate).toFixed(4));

  const waitingEvidence = hasWaitingForInputSignal(events);
  const truncatedEvidence = hasTruncatedOutputSignal(events);

  let cause: CauseId;
  let title: string;
  let explanation: string;
  const evidence: EvidenceItem[] = [...top.evidence];

  if (waitingEvidence) {
    cause = 'waiting_for_input';
    title = 'Command likely waiting for interactive input or pager';
    explanation =
      'Shell command output indicates a pager or interactive prompt (e.g., (END), --More--, [y/N], or Password:).';
    evidence.unshift(waitingEvidence);
  } else if (truncatedEvidence && (byId.has('context_bloat') || byId.has('repeated_tool_call'))) {
    cause = 'truncated_or_unseen_output';
    title = 'Truncated or oversized tool output causing re-reads';
    explanation =
      'Tool outputs are large or truncated, causing the agent to miss key details and re-read files or re-run commands repeatedly.';
    evidence.unshift(truncatedEvidence);
  } else if (byId.has('context_bloat')) {
    cause = 'bloated_context';
    title = 'Context bloat from repeated reads or oversized outputs';
    explanation =
      'The context window is filling with redundant file reads or massive outputs, increasing per-turn token cost and degrading reasoning quality.';
  } else if (byId.has('error_storm')) {
    cause = 'error_storm';
    title = 'Error storm (>=50% recent tool calls failing)';
    explanation =
      'More than half of recent tool calls are failing. Continuing without changing approach or stopping to inspect the root cause will burn tokens rapidly.';
  } else if (byId.has('repeated_error') || byId.has('no_file_changes')) {
    cause = 'missing_stop_rule';
    title = 'Agent retrying without a stop rule';
    explanation =
      'The agent is repeating failing steps without making file progress, likely because its instructions lack an explicit stop-and-ask rule after repeated failures.';
  } else if (byId.has('wasteful_subagent')) {
    cause = 'wasteful_subagent';
    title = 'Excessive subagent spawning';
    explanation =
      'Multiple subagents were spawned in quick succession, multiplying token usage when direct tool calls or a single focused pass would suffice.';
  } else {
    cause = 'repeated_identical_calls';
    title = 'Repeated identical tool calls';
    explanation =
      'The agent is invoking the exact same tool with identical arguments repeatedly without modifying any files.';
  }

  return {
    cause,
    title,
    explanation,
    confidence: top.confidence,
    evidence: evidence.slice(0, 6),
    estimatedTokensPerTurn: tokensPerTurn,
    estimatedContinuingCostTokens: continuingTokens,
    estimatedContinuingCostUsd: continuingUsd,
    costNote: 'Rough estimate priced by token type (input/output/cache_write/cache_read).',
    detections,
  };
}
