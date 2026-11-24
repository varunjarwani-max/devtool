import * as fs from 'node:fs';
import * as path from 'node:path';
import { CauseId, DetectorThresholds } from '../types.js';
import { parseSessionContent } from '../parsers/index.js';
import { runDetectors } from '../detectors/index.js';
import { diagnoseSession } from '../diagnosis/index.js';

export interface ReplayLabelEntry {
  id: string;
  file: string;
  label: 'stuck' | 'healthy';
  expectedCause?: CauseId;
  expectedNonDetection?: boolean;
  origin: 'real' | 'synthetic';
  notes?: string;
}

export interface ReplaySessionResult {
  id: string;
  file: string;
  origin: 'real' | 'synthetic';
  label: 'stuck' | 'healthy';
  predicted: 'stuck' | 'healthy';
  detectedCause?: CauseId;
  expectedCause?: CauseId;
  confidence?: number;
  outcome: 'TP' | 'FP' | 'TN' | 'FN';
}

export interface ReplaySubsetMetrics {
  totalSessions: number;
  stuckSessions: number;
  healthySessions: number;
  truePositives: number;
  falsePositives: number;
  trueNegatives: number;
  falseNegatives: number;
  catchRate: number;
  falsePositiveRate: number;
  causeAccuracy: number;
}

export interface ReplayReport extends ReplaySubsetMetrics {
  realMetrics: ReplaySubsetMetrics;
  syntheticMetrics: ReplaySubsetMetrics;
  results: ReplaySessionResult[];
}

function computeMetrics(results: ReplaySessionResult[]): ReplaySubsetMetrics {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let causeMatches = 0;
  let causeTotal = 0;

  for (const r of results) {
    if (r.outcome === 'TP') {
      tp += 1;
      if (r.expectedCause) {
        causeTotal += 1;
        if (r.detectedCause === r.expectedCause) causeMatches += 1;
      }
    } else if (r.outcome === 'FP') {
      fp += 1;
    } else if (r.outcome === 'TN') {
      tn += 1;
    } else {
      fn += 1;
    }
  }

  const stuckSessions = tp + fn;
  const healthySessions = fp + tn;
  return {
    totalSessions: results.length,
    stuckSessions,
    healthySessions,
    truePositives: tp,
    falsePositives: fp,
    trueNegatives: tn,
    falseNegatives: fn,
    catchRate: stuckSessions > 0 ? Number((tp / stuckSessions).toFixed(4)) : 0,
    falsePositiveRate: healthySessions > 0 ? Number((fp / healthySessions).toFixed(4)) : 0,
    causeAccuracy: causeTotal > 0 ? Number((causeMatches / causeTotal).toFixed(4)) : 0,
  };
}

/**
 * Runs detectors over saved sessions using shipped thresholds (never 0)
 * and reports real and synthetic metrics separately.
 */
export function runReplayHarness(
  labelsFilePath: string,
  customThresholds: Partial<DetectorThresholds> = {}
): ReplayReport {
  const absLabelsPath = path.resolve(labelsFilePath);
  const baseDir = path.dirname(absLabelsPath);
  const raw = fs.readFileSync(absLabelsPath, 'utf8');
  const entries = JSON.parse(raw) as ReplayLabelEntry[];

  const results: ReplaySessionResult[] = [];

  for (const entry of entries) {
    const sessionPath = path.resolve(baseDir, entry.file);
    const content = fs.readFileSync(sessionPath, 'utf8');
    const { events } = parseSessionContent(content, sessionPath);

    const maxTurn = events.reduce((m, e) => Math.max(m, e.turnIndex), 0);
    let firstDiagnosis = null as ReturnType<typeof diagnoseSession>;

    for (let t = 1; t <= maxTurn; t += 1) {
      const prefix = events.filter((e) => e.turnIndex <= t);
      const detections = runDetectors(prefix, customThresholds);
      if (detections.length > 0) {
        firstDiagnosis = diagnoseSession(prefix, detections, customThresholds);
        if (firstDiagnosis) break;
      }
    }

    const predicted: 'stuck' | 'healthy' = firstDiagnosis ? 'stuck' : 'healthy';
    let outcome: 'TP' | 'FP' | 'TN' | 'FN';
    if (entry.label === 'stuck' && predicted === 'stuck') {
      outcome = 'TP';
    } else if (entry.label === 'healthy' && predicted === 'stuck') {
      outcome = 'FP';
    } else if (entry.label === 'healthy' && predicted === 'healthy') {
      outcome = 'TN';
    } else {
      outcome = 'FN';
    }

    results.push({
      id: entry.id,
      file: entry.file,
      origin: entry.origin,
      label: entry.label,
      predicted,
      detectedCause: firstDiagnosis?.cause,
      expectedCause: entry.expectedCause,
      confidence: firstDiagnosis?.confidence,
      outcome,
    });
  }

  const overall = computeMetrics(results);
  const realMetrics = computeMetrics(results.filter((r) => r.origin === 'real'));
  const syntheticMetrics = computeMetrics(results.filter((r) => r.origin === 'synthetic'));

  return {
    ...overall,
    realMetrics,
    syntheticMetrics,
    results,
  };
}
