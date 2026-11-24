import { Detection, DetectorThresholds, EvidenceItem, NormalizedEvent } from '../types.js';

const READ_TOOLS = new Set(['Read', 'read_file', 'view_file', 'cat']);

/**
 * Detects context bloat:
 * 1) Same file read repeatedly (>= N times) without intervening edits to that file
 * 2) Multiple oversized tool results (>= contextBloatOversizedResultChars)
 */
export function detectContextBloat(
  events: NormalizedEvent[],
  thresholds: DetectorThresholds
): Detection | null {
  const evidence: EvidenceItem[] = [];
  let maxConfidence = 0;
  let summaryParts: string[] = [];
  let wastedTokens = 0;

  // 1) Track consecutive reads of same file without edit
  const readsSinceEdit = new Map<string, NormalizedEvent[]>();
  const peakReads = new Map<string, NormalizedEvent[]>();

  for (const ev of events) {
    if (ev.kind === 'tool_call' && ev.filePath) {
      if (ev.isFileMutation) {
        readsSinceEdit.set(ev.filePath, []);
      } else if (ev.toolName && READ_TOOLS.has(ev.toolName)) {
        const list = readsSinceEdit.get(ev.filePath) ?? [];
        list.push(ev);
        readsSinceEdit.set(ev.filePath, list);
        const prevPeak = peakReads.get(ev.filePath) ?? [];
        if (list.length > prevPeak.length) {
          peakReads.set(ev.filePath, [...list]);
        }
      }
    }
  }

  for (const [filePath, reads] of peakReads.entries()) {
    if (reads.length >= thresholds.contextBloatSameFileReads) {
      const conf = Math.min(0.94, 0.74 + (reads.length - thresholds.contextBloatSameFileReads) * 0.08);
      if (conf > maxConfidence) maxConfidence = conf;
      summaryParts.push(`"${filePath}" read ${reads.length} times without edits`);
      wastedTokens += (reads.length - 1) * 3000;
      for (const r of reads.slice(-3)) {
        evidence.push({
          turnIndex: r.turnIndex,
          lineNumber: r.lineNumber,
          toolName: r.toolName,
          summary: `Re-read ${filePath}`,
        });
      }
    }
  }

  // 2) Oversized tool results
  const oversized = events.filter(
    (e) => e.kind === 'tool_result' && (e.toolOutputLength ?? 0) >= thresholds.contextBloatOversizedResultChars
  );
  if (oversized.length >= 2) {
    const conf = Math.min(0.92, 0.74 + (oversized.length - 2) * 0.06);
    if (conf > maxConfidence) maxConfidence = conf;
    const totalChars = oversized.reduce((a, e) => a + (e.toolOutputLength ?? 0), 0);
    summaryParts.push(`${oversized.length} oversized tool outputs (${Math.round(totalChars / 1000)}k chars)`);
    wastedTokens += Math.round(totalChars / 4);
    for (const o of oversized.slice(-3)) {
      evidence.push({
        turnIndex: o.turnIndex,
        lineNumber: o.lineNumber,
        toolName: o.toolName,
        summary: `Oversized output (${o.toolOutputLength} chars) from ${o.toolName ?? 'tool'}`,
      });
    }
  }

  if (maxConfidence === 0) return null;

  return {
    detectorId: 'context_bloat',
    confidence: maxConfidence,
    severity: maxConfidence >= 0.85 ? 'high' : 'medium',
    summary: `Context bloat: ${summaryParts.join('; ')}`,
    evidence: evidence.slice(0, 5),
    estimatedWastedTokens: wastedTokens,
  };
}
