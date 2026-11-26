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

export interface ReplayMissingEntry {
  id: string;
  file: string;
}

export interface ReplaySkippedEntry {
  id: string;
  reason: string;
}

export interface ReplayReport extends ReplaySubsetMetrics {
  realMetrics: ReplaySubsetMetrics;
  syntheticMetrics: ReplaySubsetMetrics;
  results: ReplaySessionResult[];
  /** Entries whose session file does not exist. They are not scored. */
  missing: ReplayMissingEntry[];
  /** Entries deliberately not scored (e.g. UNSURE/DISAGREE windows). */
  skipped: ReplaySkippedEntry[];
  /** Scored entries in which the parser found zero tool_call events. */
  noToolCallEntries: string[];
}

export interface ReplayOptions {
  /** Directory holding session files for window-format label files. Defaults to <labelsDir>/spotcheck-sessions. */
  sessionsDir?: string;
}

interface WindowLabelEntry {
  id: string;
  session_id: string;
  file: string;
  start_line: number;
  end_line: number;
  label: string;
  expectedCause?: CauseId | null;
}

interface WindowLabelFile {
  windows: WindowLabelEntry[];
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

function firstDiagnosisFor(
  events: ReturnType<typeof parseSessionContent>['events'],
  thresholds: Partial<DetectorThresholds>
): ReturnType<typeof diagnoseSession> {
  const maxTurn = events.reduce((m, e) => Math.max(m, e.turnIndex), 0);
  for (let t = 1; t <= maxTurn; t += 1) {
    const prefix = events.filter((e) => e.turnIndex <= t);
    const detections = runDetectors(prefix, thresholds);
    if (detections.length > 0) {
      const diagnosis = diagnoseSession(prefix, detections, thresholds);
      if (diagnosis) return diagnosis;
    }
  }
  return null as ReturnType<typeof diagnoseSession>;
}

function classify(label: 'stuck' | 'healthy', predicted: 'stuck' | 'healthy'): ReplaySessionResult['outcome'] {
  if (label === 'stuck') return predicted === 'stuck' ? 'TP' : 'FN';
  return predicted === 'stuck' ? 'FP' : 'TN';
}

function buildReport(
  results: ReplaySessionResult[],
  missing: ReplayMissingEntry[],
  skipped: ReplaySkippedEntry[],
  noToolCallEntries: string[]
): ReplayReport {
  return {
    ...computeMetrics(results),
    realMetrics: computeMetrics(results.filter((r) => r.origin === 'real')),
    syntheticMetrics: computeMetrics(results.filter((r) => r.origin === 'synthetic')),
    results,
    missing,
    skipped,
    noToolCallEntries,
  };
}

function runWindowLabels(
  labels: WindowLabelFile,
  baseDir: string,
  thresholds: Partial<DetectorThresholds>,
  options: ReplayOptions
): ReplayReport {
  const sessionsDir = path.resolve(baseDir, options.sessionsDir ?? 'spotcheck-sessions');
  const results: ReplaySessionResult[] = [];
  const missing: ReplayMissingEntry[] = [];
  const skipped: ReplaySkippedEntry[] = [];
  const noToolCallEntries: string[] = [];

  for (const w of labels.windows) {
    if (w.label !== 'STUCK' && w.label !== 'HEALTHY') {
      skipped.push({ id: w.id, reason: `label ${w.label} is excluded from scoring` });
      continue;
    }
    const sessionPath = path.join(sessionsDir, w.file);
    if (!fs.existsSync(sessionPath)) {
      missing.push({ id: w.id, file: w.file });
      continue;
    }
    const offsetPath = sessionPath.replace(/\.jsonl$/, '.offset.txt');
    const offset = fs.existsSync(offsetPath) ? Number(fs.readFileSync(offsetPath, 'utf8').trim()) : 1;
    const lines = fs.readFileSync(sessionPath, 'utf8').split('\n');
    const from = Math.max(0, w.start_line - offset);
    const to = Math.min(lines.length, w.end_line - offset + 1);
    const { events } = parseSessionContent(lines.slice(from, to).join('\n'), sessionPath);
    if (!events.some((e) => e.kind === 'tool_call')) noToolCallEntries.push(w.id);

    const diagnosis = firstDiagnosisFor(events, thresholds);
    const label = w.label === 'STUCK' ? 'stuck' : 'healthy';
    const predicted: 'stuck' | 'healthy' = diagnosis ? 'stuck' : 'healthy';
    results.push({
      id: w.id,
      file: w.file,
      origin: 'real',
      label,
      predicted,
      detectedCause: diagnosis?.cause,
      expectedCause: w.expectedCause ?? undefined,
      confidence: diagnosis?.confidence,
      outcome: classify(label, predicted),
    });
  }
  return buildReport(results, missing, skipped, noToolCallEntries);
}

/**
 * Runs detectors over saved sessions using shipped thresholds (never 0)
 * and reports real and synthetic metrics separately. Accepts either an array
 * of session entries or the window-label object used by eval/swe-chat/labels.json.
 * Entries whose session file is absent are reported in `missing`, not scored.
 */
export function runReplayHarness(
  labelsFilePath: string,
  customThresholds: Partial<DetectorThresholds> = {},
  options: ReplayOptions = {}
): ReplayReport {
  const absLabelsPath = path.resolve(labelsFilePath);
  const baseDir = path.dirname(absLabelsPath);
  const parsed = JSON.parse(fs.readFileSync(absLabelsPath, 'utf8')) as ReplayLabelEntry[] | WindowLabelFile;

  if (!Array.isArray(parsed)) {
    if (Array.isArray(parsed?.windows)) return runWindowLabels(parsed, baseDir, customThresholds, options);
    throw new Error(`Unrecognised labels format in ${absLabelsPath}: expected an array or an object with "windows".`);
  }

  const results: ReplaySessionResult[] = [];
  const missing: ReplayMissingEntry[] = [];
  const noToolCallEntries: string[] = [];

  for (const entry of parsed) {
    const sessionPath = path.resolve(baseDir, entry.file);
    if (!fs.existsSync(sessionPath)) {
      missing.push({ id: entry.id, file: entry.file });
      continue;
    }
    const { events } = parseSessionContent(fs.readFileSync(sessionPath, 'utf8'), sessionPath);
    if (!events.some((e) => e.kind === 'tool_call')) noToolCallEntries.push(entry.id);

    const firstDiagnosis = firstDiagnosisFor(events, customThresholds);
    const predicted: 'stuck' | 'healthy' = firstDiagnosis ? 'stuck' : 'healthy';
    results.push({
      id: entry.id,
      file: entry.file,
      origin: entry.origin,
      label: entry.label,
      predicted,
      detectedCause: firstDiagnosis?.cause,
      expectedCause: entry.expectedCause,
      confidence: firstDiagnosis?.confidence,
      outcome: classify(entry.label, predicted),
    });
  }
  return buildReport(results, missing, [], noToolCallEntries);
}
