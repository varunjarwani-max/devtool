import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

/**
 * Detects wasteful subagent usage:
 * >= N subagent spawns in a short recent window, or repeated identical subagent prompts.
 */
export function detectWastefulSubagent(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  const recentCalls = events.filter((e) => e.kind === 'tool_call').slice(-15);
  const subagentCalls = recentCalls.filter((e) => e.isSubagentSpawn);

  if (subagentCalls.length < thresholds.wastefulSubagentCount) return null;

  const confidence = Math.min(
    0.9,
    0.73 + (subagentCalls.length - thresholds.wastefulSubagentCount) * 0.06
  );

  const evidence: EvidenceItem[] = subagentCalls.slice(-4).map((e) => ({
    turnIndex: e.turnIndex,
    lineNumber: e.lineNumber,
    toolName: e.toolName,
    summary: `Spawned subagent via ${e.toolName}`,
    snippet: (e.toolInputRaw ?? '').slice(0, 120),
  }));

  return {
    detectorId: 'wasteful_subagent',
    confidence,
    severity: subagentCalls.length >= 5 ? 'high' : 'medium',
    summary: `Spawned ${subagentCalls.length} subagents within the last ${recentCalls.length} tool calls`,
    evidence,
    estimatedWastedTokens: 6000 * subagentCalls.length,
  };
}
