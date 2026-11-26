import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

function canonicalToolSignature(ev: NormalizedEvent): string {
  const name = ev.toolName ?? 'unknown';
  const input = ev.toolInputRaw ?? '';
  return `${name}::${input}`;
}

function estimateTurnTokens(events: NormalizedEvent[]): number {
  const usages = events.filter((e) => e.kind === 'token_usage' && e.usage);
  if (usages.length === 0) return 2500;
  const recent = usages.slice(-3);
  const sum = recent.reduce((acc, e) => acc + (e.usage?.totalTokens ?? 0), 0);
  return Math.max(500, Math.round(sum / recent.length));
}

/**
 * Detects repeated identical tool calls (same tool + same arguments)
 * without intervening file mutations.
 */
export function detectRepeatedToolCalls(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  const toolCalls = events.filter((e) => e.kind === 'tool_call');
  if (toolCalls.length < thresholds.repeatedToolCallCount) return null;

  // Look at recent window of up to 12 tool calls
  const window = toolCalls.slice(-12);
  const counts = new Map<string, NormalizedEvent[]>();

  for (const call of window) {
    const sig = canonicalToolSignature(call);
    const list = counts.get(sig) ?? [];
    list.push(call);
    counts.set(sig, list);
  }

  let bestSig = '';
  let bestList: NormalizedEvent[] = [];
  for (const [sig, list] of counts.entries()) {
    if (list.length > bestList.length) {
      bestSig = sig;
      bestList = list;
    }
  }

  if (bestList.length < thresholds.repeatedToolCallCount) return null;

  // Check if there was a file mutation between the first and last repeated call
  const firstLine = bestList[0].lineNumber;
  const lastLine = bestList[bestList.length - 1].lineNumber;
  const hasMutationBetween = events.some(
    (e) => e.isFileMutation && e.lineNumber > firstLine && e.lineNumber < lastLine
  );

  // If the agent edited files between retries, it's iterating, not stuck identically
  if (hasMutationBetween) return null;

  const extraRepeats = bestList.length - thresholds.repeatedToolCallCount;
  const confidence = Math.min(0.98, 0.78 + extraRepeats * 0.08);
  const toolName = bestList[0].toolName ?? 'unknown';
  const evidence: EvidenceItem[] = bestList.slice(-4).map((e) => ({
    turnIndex: e.turnIndex,
    lineNumber: e.lineNumber,
    toolName: e.toolName,
    summary: `Called ${toolName} with identical args`,
    snippet: (e.toolInputRaw ?? '').slice(0, 140),
  }));

  return {
    detectorId: 'repeated_tool_call',
    confidence,
    severity: bestList.length >= 4 ? 'high' : 'medium',
    summary: `Tool "${toolName}" called ${bestList.length} times with identical arguments (${bestSig.slice(0, 80)})`,
    evidence,
    estimatedWastedTokens: estimateTurnTokens(events) * (bestList.length - 1),
  };
}
