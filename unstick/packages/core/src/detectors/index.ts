import { DEFAULT_THRESHOLDS, Detection, DetectorThresholds, NormalizedEvent } from '../types.js';
import { detectRepeatedToolCalls } from './repeatedToolCall.js';
import { detectRepeatedErrors } from './repeatedError.js';
import { detectNoFileChanges } from './noFileChanges.js';
import { detectErrorStorm } from './errorStorm.js';
import { detectContextBloat } from './contextBloat.js';
import { detectWastefulSubagent } from './wastefulSubagent.js';

export function runDetectors(
  events: NormalizedEvent[],
  customThresholds: Partial<DetectorThresholds> = {}
): Detection[] {
  const thresholds: DetectorThresholds = { ...DEFAULT_THRESHOLDS, ...customThresholds };

  const candidates = [
    detectRepeatedToolCalls(events, thresholds),
    detectRepeatedErrors(events, thresholds),
    detectNoFileChanges(events, thresholds),
    detectErrorStorm(events, thresholds),
    detectContextBloat(events, thresholds),
    detectWastefulSubagent(events, thresholds),
  ].filter((d): d is Detection => d !== null);

  return candidates
    .filter((d) => d.confidence >= thresholds.minConfidence)
    .sort((a, b) => b.confidence - a.confidence);
}
