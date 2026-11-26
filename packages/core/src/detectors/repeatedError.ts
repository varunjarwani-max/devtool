import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

function normalizeError(err: string): string {
  return err
    .toLowerCase()
    .replace(/\b\d+\b/g, '#')
    .replace(/0x[0-9a-f]+/gi, '0x#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

/**
 * Detects >= N repeated identical/near-identical errors in recent tool results
 * ONLY when no file-mutating tool call occurred between occurrences and the
 * session has not recovered (last 2 tool results are not clean).
 */
export function detectRepeatedErrors(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  // Recovery window: if the last 2 tool results succeeded, old errors have expired
  const recentResults = events.filter((e) => e.kind === 'tool_result').slice(-2);
  if (recentResults.length >= 2 && recentResults.every((r) => !r.isError)) {
    return null;
  }

  // Only consider events after the last file mutation so edits between retries reset the streak
  let lastMutationLine = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].isFileMutation) {
      lastMutationLine = events[i].lineNumber;
      break;
    }
  }

  const errorResults = events
    .filter(
      (e) =>
        e.lineNumber > lastMutationLine &&
        e.kind === 'tool_result' &&
        e.isError &&
        (e.errorText ?? e.toolOutput)
    )
    .slice(-12);

  if (errorResults.length < thresholds.repeatedErrorCount) return null;

  const groups = new Map<string, NormalizedEvent[]>();
  for (const ev of errorResults) {
    const norm = normalizeError(ev.errorText ?? ev.toolOutput ?? '');
    if (!norm) continue;
    const arr = groups.get(norm) ?? [];
    arr.push(ev);
    groups.set(norm, arr);
  }

  let topGroup: NormalizedEvent[] = [];
  for (const arr of groups.values()) {
    if (arr.length > topGroup.length) {
      topGroup = arr;
    }
  }

  if (topGroup.length < thresholds.repeatedErrorCount) return null;

  const confidence = Math.min(0.97, 0.76 + (topGroup.length - thresholds.repeatedErrorCount) * 0.08);
  const evidence: EvidenceItem[] = topGroup.slice(-4).map((e) => ({
    turnIndex: e.turnIndex,
    lineNumber: e.lineNumber,
    toolName: e.toolName,
    summary: `Repeated error from ${e.toolName ?? 'tool'}`,
    snippet: (e.errorText ?? e.toolOutput ?? '').slice(0, 160),
  }));

  const usages = events.filter((e) => e.kind === 'token_usage' && e.usage).slice(-3);
  const avgTokens = usages.length > 0
    ? Math.round(usages.reduce((a, e) => a + (e.usage?.totalTokens ?? 0), 0) / usages.length)
    : 2500;

  return {
    detectorId: 'repeated_error',
    confidence,
    severity: topGroup.length >= 4 ? 'high' : 'medium',
    summary: `Same error occurred ${topGroup.length} times without an intervening file edit`,
    evidence,
    estimatedWastedTokens: avgTokens * (topGroup.length - 1),
  };
}
