import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

/**
 * Detects an error storm: >= 50% of recent tool results failing
 * over a window of at least errorStormWindow results, ignoring sessions
 * that are actively editing files between checks or have already recovered.
 */
export function detectErrorStorm(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  const results = events.filter((e) => e.kind === 'tool_result');
  if (results.length < thresholds.errorStormWindow) return null;

  // Recovery check: if the last 2 tool results succeeded, do not alert on past errors
  const tail = results.slice(-2);
  if (tail.every((r) => !r.isError)) {
    return null;
  }

  const window = results.slice(-thresholds.errorStormWindow);
  const minLine = window[0].lineNumber;
  const maxLine = window[window.length - 1].lineNumber;

  // If the agent made file edits during this error window, it is iterating on fixes, not stuck in an unedited storm
  const mutationsInWindow = events.filter(
    (e) => e.isFileMutation && e.lineNumber >= minLine && e.lineNumber <= maxLine
  ).length;
  if (mutationsInWindow >= 2) {
    return null;
  }

  const failures = window.filter((e) => e.isError);
  const ratio = failures.length / window.length;

  if (ratio < thresholds.errorStormRatio) return null;

  const confidence = Math.min(0.96, 0.73 + (ratio - thresholds.errorStormRatio) * 0.45);
  const evidence: EvidenceItem[] = failures.slice(-4).map((e) => ({
    turnIndex: e.turnIndex,
    lineNumber: e.lineNumber,
    toolName: e.toolName,
    summary: `Failed ${e.toolName ?? 'tool'} call`,
    snippet: (e.errorText ?? e.toolOutput ?? '').slice(0, 140),
  }));

  return {
    detectorId: 'error_storm',
    confidence,
    severity: ratio >= 0.75 ? 'high' : 'medium',
    summary: `Error storm: ${failures.length}/${window.length} (${Math.round(ratio * 100)}%) recent tool calls failed`,
    evidence,
    estimatedWastedTokens: 2200 * failures.length,
  };
}
