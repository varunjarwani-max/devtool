import * as path from 'node:path';
import { AgentFormat, NormalizedEvent } from '../types.js';
import {
  ClaudeParserState,
  createClaudeParserState,
  parseClaudeLine,
} from './claude.js';
import {
  CodexParserState,
  createCodexParserState,
  parseCodexLine,
} from './codex.js';
import {
  AntigravityParserState,
  createAntigravityParserState,
  parseAntigravityLine,
} from './antigravity.js';

export function detectAgentFormat(sampleLines: string[], filePath?: string): AgentFormat {
  for (const line of sampleLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object') continue;
      if (
        'step_index' in obj &&
        (obj.type === 'USER_INPUT' ||
          obj.type === 'PLANNER_RESPONSE' ||
          obj.type === 'GENERIC' ||
          obj.type === 'SYSTEM_MESSAGE' ||
          obj.type === 'ERROR_MESSAGE')
      ) {
        return 'antigravity';
      }
      if (
        obj.type === 'session_meta' ||
        obj.type === 'response_item' ||
        obj.type === 'event_msg' ||
        obj.type === 'turn_context'
      ) {
        return 'codex';
      }
      if (
        (obj.type === 'user' || obj.type === 'assistant' || obj.type === 'system') &&
        ('message' in obj || 'sessionId' in obj || 'uuid' in obj)
      ) {
        return 'claude';
      }
    } catch {
      // Ignore malformed sample line
    }
  }

  if (filePath) {
    const lower = filePath.toLowerCase();
    if (lower.includes('antigravity') || lower.endsWith('transcript.jsonl')) return 'antigravity';
    if (lower.includes('rollout-') || lower.includes('.codex')) return 'codex';
    if (lower.includes('.claude')) return 'claude';
  }

  return 'unknown';
}

export class SessionParser {
  private format: AgentFormat;
  private claudeState: ClaudeParserState;
  private codexState: CodexParserState;
  private antigravityState: AntigravityParserState;
  private lineNumber = 0;

  constructor(format: AgentFormat = 'unknown', fallbackSessionId?: string) {
    this.format = format;
    const id = fallbackSessionId ?? 'session';
    this.claudeState = createClaudeParserState(id);
    this.codexState = createCodexParserState(id);
    this.antigravityState = createAntigravityParserState(id);
  }

  getFormat(): AgentFormat {
    return this.format;
  }

  parseLine(rawLine: string, filePath?: string): NormalizedEvent[] {
    this.lineNumber += 1;
    if (this.format === 'unknown') {
      this.format = detectAgentFormat([rawLine], filePath);
    }
    if (this.format === 'antigravity') {
      return parseAntigravityLine(rawLine, this.lineNumber, this.antigravityState);
    }
    if (this.format === 'codex') {
      return parseCodexLine(rawLine, this.lineNumber, this.codexState);
    }
    return parseClaudeLine(rawLine, this.lineNumber, this.claudeState);
  }

  parseContent(content: string, filePath?: string): NormalizedEvent[] {
    const lines = content.split(/\r?\n/);
    if (this.format === 'unknown') {
      this.format = detectAgentFormat(lines.slice(0, 15), filePath);
    }
    const events: NormalizedEvent[] = [];
    for (const line of lines) {
      const parsed = this.parseLine(line, filePath);
      if (parsed.length > 0) {
        events.push(...parsed);
      }
    }
    return events;
  }
}

export function parseSessionContent(content: string, filePath?: string): {
  format: AgentFormat;
  events: NormalizedEvent[];
} {
  const baseName = filePath ? path.basename(filePath, path.extname(filePath)) : 'session';
  const parser = new SessionParser('unknown', baseName);
  const events = parser.parseContent(content, filePath);
  return { format: parser.getFormat(), events };
}
