import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

/**
 * Detects >= N consecutive turns with active tool usage after a prior edit
 * but zero further file mutations.
 * Never fires on read-only sessions that have made no edits at all.
 */
export function detectNoFileChanges(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  // Never fire on sessions that have made no edits at all (read-only research/review)
  let lastMutationLine = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].isFileMutation) {
      lastMutationLine = events[i].lineNumber;
      break;
    }
  }
  if (lastMutationLine === -1) return null;

  const trailingEvents = events.filter((e) => e.lineNumber > lastMutationLine);
  const trailingCalls = trailingEvents.filter((e) => e.kind === 'tool_call');
  const trailingTurns = new Set(trailingCalls.map((e) => e.turnIndex));

  if (trailingTurns.size < thresholds.noFileChangesTurns) return null;

  const trailingErrors = trailingEvents.filter((e) => e.kind === 'tool_result' && e.isError).length;
  if (trailingErrors === 0) {
    return null;
  }

  const confidence = Math.min(0.92, 0.74 + (trailingTurns.size - thresholds.noFileChangesTurns) * 0.04);

  const evidence: EvidenceItem[] = trailingCalls.slice(-4).map((e) => ({
    turnIndex: e.turnIndex,
    lineNumber: e.lineNumber,
    toolName: e.toolName,
    summary: `Turn ${e.turnIndex}: ${e.toolName} (no file changes)`,
    snippet: (e.toolInputRaw ?? '').slice(0, 120),
  }));

  return {
    detectorId: 'no_file_changes',
    confidence,
    severity: trailingTurns.size >= thresholds.noFileChangesTurns + 3 ? 'high' : 'medium',
    summary: `No file edits across ${trailingTurns.size} consecutive tool-using turns (${trailingErrors} errors)`,
    evidence,
    estimatedWastedTokens: 2000 * Math.max(1, trailingTurns.size - 2),
  };
}
