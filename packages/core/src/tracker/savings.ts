import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SavingsRecord } from '../types.js';

export function getDefaultSavingsPath(): string {
  return path.join(os.homedir(), '.unstick', 'savings.jsonl');
}

export interface SavingsSummary {
  totalAlerts: number;
  acceptedCount: number;
  rejectedCount: number;
  acceptanceRate: number;
  estimatedCurrentSessionTokensSaved: number;
  estimatedCurrentSessionUsdSaved: number;
  futureSessionFixesApplied: number;
  note: string;
}

export class SavingsTracker {
  private readonly filePath: string;

  constructor(filePath: string = getDefaultSavingsPath()) {
    this.filePath = filePath;
  }

  record(entry: Omit<SavingsRecord, 'id' | 'timestamp'>): SavingsRecord {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const isFutureOnly = entry.fixKind === 'file_edit' || entry.scope === 'future_sessions';
    const full: SavingsRecord = {
      id: `sav-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      ...entry,
      scope: isFutureOnly ? 'future_sessions' : (entry.scope ?? 'current_session'),
      // File edits (CLAUDE.md, AGENTS.md, settings.json) cannot help the already-running session
      estimatedTokensSaved: isFutureOnly ? 0 : entry.estimatedTokensSaved,
      estimatedUsdSaved: isFutureOnly ? 0 : entry.estimatedUsdSaved,
    };
    fs.appendFileSync(this.filePath, JSON.stringify(full) + '\n', 'utf8');
    return full;
  }

  readAll(): SavingsRecord[] {
    if (!fs.existsSync(this.filePath)) return [];
    const lines = fs.readFileSync(this.filePath, 'utf8').split(/\r?\n/);
    const records: SavingsRecord[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed) as SavingsRecord);
      } catch {
        // Ignore malformed line
      }
    }
    return records;
  }

  getSummary(): SavingsSummary {
    const records = this.readAll();
    const totalAlerts = records.length;
    const accepted = records.filter((r) => r.accepted);
    const acceptedCount = accepted.length;
    const rejectedCount = totalAlerts - acceptedCount;
    const currentSessionAccepted = accepted.filter((r) => r.scope !== 'future_sessions');
    const futureSessionFixesApplied = accepted.filter((r) => r.scope === 'future_sessions').length;

    const estimatedCurrentSessionTokensSaved = currentSessionAccepted.reduce(
      (a, r) => a + r.estimatedTokensSaved,
      0
    );
    const estimatedCurrentSessionUsdSaved = Number(
      currentSessionAccepted.reduce((a, r) => a + r.estimatedUsdSaved, 0).toFixed(4)
    );

    return {
      totalAlerts,
      acceptedCount,
      rejectedCount,
      acceptanceRate: totalAlerts > 0 ? Number((acceptedCount / totalAlerts).toFixed(4)) : 0,
      estimatedCurrentSessionTokensSaved,
      estimatedCurrentSessionUsdSaved,
      futureSessionFixesApplied,
      note: 'Rough estimate only. Config/instruction edits (CLAUDE.md, settings.json) apply to future sessions and are counted as 0 current-session tokens saved.',
    };
  }
}
