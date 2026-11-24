import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { NormalizedEvent } from './types.js';
import { SessionParser } from './parsers/index.js';

export interface WatcherOptions {
  paths?: string[];
  pollIntervalMs?: number;
  fromBeginning?: boolean;
}

interface TailedFile {
  filePath: string;
  offset: number;
  partialLine: string;
  parser: SessionParser;
}

export function getDefaultLogDirectories(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.claude', 'projects'),
    path.join(home, '.codex', 'sessions'),
    path.join(home, '.gemini', 'antigravity', 'brain'),
  ];
}

function shouldSkipJsonl(fullPath: string): boolean {
  const norm = fullPath.replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/antigravity/')) {
    // Only tail main transcript.jsonl; skip transcript_full.jsonl, chunks/, and swarm/board.jsonl
    return !norm.endsWith('/logs/transcript.jsonl');
  }
  return false;
}

function findJsonlFiles(dirPath: string, maxDepth = 5): string[] {
  if (maxDepth < 0 || !fs.existsSync(dirPath)) return [];
  const stat = fs.statSync(dirPath);
  if (stat.isFile()) {
    return dirPath.endsWith('.jsonl') && !shouldSkipJsonl(dirPath) ? [dirPath] : [];
  }
  if (!stat.isDirectory()) return [];

  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile() && entry.name.endsWith('.jsonl') && !shouldSkipJsonl(full)) {
      results.push(full);
    } else if (entry.isDirectory() && maxDepth > 0) {
      results.push(...findJsonlFiles(full, maxDepth - 1));
    }
  }
  return results;
}

/**
 * Incremental JSONL session log tailer.
 * Reads only newly appended bytes per file using a byte-offset cursor.
 */
export class SessionWatcher extends EventEmitter {
  private readonly targets: string[];
  private readonly pollIntervalMs: number;
  private readonly fromBeginning: boolean;
  private readonly files = new Map<string, TailedFile>();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(options: WatcherOptions = {}) {
    super();
    this.targets = options.paths && options.paths.length > 0
      ? options.paths
      : getDefaultLogDirectories();
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.fromBeginning = options.fromBeginning ?? false;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scanAndRead();
    this.timer = setInterval(() => {
      this.scanAndRead();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  scanAndRead(): NormalizedEvent[] {
    const discovered = new Set<string>();
    for (const target of this.targets) {
      for (const file of findJsonlFiles(target)) {
        discovered.add(file);
      }
    }

    const allNewEvents: NormalizedEvent[] = [];
    for (const filePath of discovered) {
      try {
        const events = this.readIncremental(filePath);
        if (events.length > 0) {
          allNewEvents.push(...events);
        }
      } catch (err) {
        this.emit('error', err);
      }
    }
    return allNewEvents;
  }

  private readIncremental(filePath: string): NormalizedEvent[] {
    const stat = fs.statSync(filePath);
    let entry = this.files.get(filePath);

    if (!entry) {
      const initialOffset = this.fromBeginning ? 0 : stat.size;
      entry = {
        filePath,
        offset: initialOffset,
        partialLine: '',
        parser: new SessionParser('unknown', path.basename(filePath, '.jsonl')),
      };
      this.files.set(filePath, entry);
      if (!this.fromBeginning) {
        return [];
      }
    }

    if (stat.size < entry.offset) {
      entry.offset = 0;
      entry.partialLine = '';
    }

    const bytesToRead = stat.size - entry.offset;
    if (bytesToRead <= 0) return [];

    const fd = fs.openSync(filePath, 'r');
    let chunk = '';
    try {
      const buffer = Buffer.allocUnsafe(bytesToRead);
      const bytesRead = fs.readSync(fd, buffer, 0, bytesToRead, entry.offset);
      entry.offset += bytesRead;
      chunk = buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }

    const combined = entry.partialLine + chunk;
    const lines = combined.split(/\r?\n/);
    entry.partialLine = lines.pop() ?? '';

    const emitted: NormalizedEvent[] = [];
    for (const line of lines) {
      const parsed = entry.parser.parseLine(line, filePath);
      if (parsed.length > 0) {
        emitted.push(...parsed);
      }
    }

    if (emitted.length > 0) {
      this.emit('events', { filePath, events: emitted });
    }
    return emitted;
  }
}
