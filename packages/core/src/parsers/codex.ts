import { NormalizedEvent, TokenUsage } from '../types.js';
import { redactObject, redactSecrets } from '../redact.js';

const CODEX_MUTATION_TOOLS = new Set([
  'apply_patch',
  'write_file',
  'edit_file',
  'patch_file',
]);

const CODEX_SUBAGENT_TOOLS = new Set(['spawn_agent', 'subagent', 'delegate']);

export interface CodexParserState {
  sessionId: string;
  turnIndex: number;
  cwd?: string;
  toolCallById: Map<string, { toolName: string; filePath?: string }>;
  lastAgentToolCall?: { toolCallId: string; toolName: string; filePath?: string };
}

export function createCodexParserState(fallbackSessionId = 'unknown-codex'): CodexParserState {
  return {
    sessionId: fallbackSessionId,
    turnIndex: 0,
    toolCallById: new Map(),
  };
}

function safeParseArguments(raw: unknown): { obj?: Record<string, unknown>; rawStr?: string } {
  if (raw && typeof raw === 'object') {
    const redacted = redactObject(raw as Record<string, unknown>);
    return { obj: redacted, rawStr: JSON.stringify(redacted) };
  }
  if (typeof raw === 'string') {
    const redactedStr = redactSecrets(raw);
    try {
      const parsed = JSON.parse(redactedStr);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { obj: parsed as Record<string, unknown>, rawStr: redactedStr };
      }
    } catch {
      // Not JSON (e.g. raw apply_patch diff)
    }
    return { rawStr: redactedStr };
  }
  return {};
}

function extractCodexFilePath(toolName: string, inputObj?: Record<string, unknown>, rawStr?: string): string | undefined {
  if (inputObj) {
    const candidate = inputObj.file_path ?? inputObj.path ?? inputObj.target_file;
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  if (toolName === 'apply_patch' && rawStr) {
    const match = rawStr.match(/\*\*\* (?:Update|Add|Delete) File:\s*(.+)/);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

function detectCodexOutputError(output: string, payload: Record<string, unknown>): boolean {
  if (payload.is_error === true || payload.status === 'error' || payload.status === 'failed') {
    return true;
  }
  if (typeof payload.exit_code === 'number' && payload.exit_code !== 0) {
    return true;
  }
  if (/(?:Exit code|Process exited with code)\s*:\s*[1-9]\d*/i.test(output)) {
    return true;
  }
  if (/^tool exec result:\s*Script failed\b/i.test(output)) {
    return true;
  }
  return false;
}

function extractCodexUsage(payload: Record<string, unknown>): TokenUsage | undefined {
  const info = (payload.info && typeof payload.info === 'object' ? payload.info : payload) as Record<string, unknown>;
  const usageObj = (info.total_token_usage ?? info.last_token_usage ?? info.usage ?? info) as Record<string, unknown>;
  const inputTokens = typeof usageObj.input_tokens === 'number' ? usageObj.input_tokens : 0;
  const outputTokens = typeof usageObj.output_tokens === 'number' ? usageObj.output_tokens : 0;
  const cachedTokens = typeof usageObj.cached_input_tokens === 'number' ? usageObj.cached_input_tokens : 0;
  const total = typeof usageObj.total_tokens === 'number'
    ? usageObj.total_tokens
    : inputTokens + outputTokens + cachedTokens;
  if (total === 0) return undefined;
  return {
    inputTokens,
    outputTokens,
    cacheCreationTokens: 0,
    cacheReadTokens: cachedTokens,
    totalTokens: total,
  };
}

/**
 * Parses a single Codex rollout JSONL line into zero or more NormalizedEvents.
 * Tolerates unknown line types and evolving payload schemas.
 */
export function parseCodexLine(
  rawLine: string,
  lineNumber: number,
  state: CodexParserState
): NormalizedEvent[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];

  let record: Record<string, unknown>;
  try {
    record = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }

  if (!record || typeof record !== 'object') return [];
  const type = typeof record.type === 'string' ? record.type : 'unknown';
  const timestamp = typeof record.timestamp === 'string' ? record.timestamp : new Date(0).toISOString();
  const payload = record.payload && typeof record.payload === 'object'
    ? (record.payload as Record<string, unknown>)
    : undefined;

  if (!payload) return [];

  if (type === 'session_meta') {
    const sid = typeof payload.id === 'string' ? payload.id : typeof payload.session_id === 'string' ? payload.session_id : undefined;
    if (sid && sid.length > 0) {
      state.sessionId = sid;
    }
    if (typeof payload.cwd === 'string') {
      state.cwd = payload.cwd;
    }
    return [];
  }

  if (type === 'turn_context') {
    state.turnIndex += 1;
    return [];
  }

  if (type === 'event_msg') {
    const pType = typeof payload.type === 'string' ? payload.type : '';
    if (pType === 'task_started') {
      state.turnIndex += 1;
      return [{
        id: `codex-ev-${lineNumber}`,
        sessionId: state.sessionId,
        agent: 'codex',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'user_prompt',
        cwd: state.cwd,
      }];
    }
    if (pType === 'agent_message' && typeof payload.message === 'string') {
      const msg = payload.message;
      if (msg.startsWith('tool exec call:')) {
        const callMatch = msg.match(/tools\.([a-zA-Z0-9_]+)\(([\s\S]*?)\)\s*;?\s*(?:\n|$)/);
        const toolName = callMatch?.[1] ?? 'shell_command';
        const { obj, rawStr } = safeParseArguments(callMatch?.[2] ?? msg);
        const filePath = extractCodexFilePath(toolName, obj, rawStr);
        const toolCallId = `codex-agent-call-${lineNumber}`;
        state.lastAgentToolCall = { toolCallId, toolName, filePath };
        return [{
          id: toolCallId,
          sessionId: state.sessionId,
          agent: 'codex',
          turnIndex: state.turnIndex,
          lineNumber,
          timestamp,
          kind: 'tool_call',
          toolCallId,
          toolName,
          toolInput: obj,
          toolInputRaw: rawStr,
          filePath,
          isFileMutation: CODEX_MUTATION_TOOLS.has(toolName),
          isSubagentSpawn: CODEX_SUBAGENT_TOOLS.has(toolName),
          cwd: state.cwd,
        }];
      }
      if (msg.startsWith('tool exec result:')) {
        const output = redactSecrets(msg);
        const isError = detectCodexOutputError(output, payload);
        const prev = state.lastAgentToolCall;
        return [{
          id: `codex-agent-res-${lineNumber}`,
          sessionId: state.sessionId,
          agent: 'codex',
          turnIndex: state.turnIndex,
          lineNumber,
          timestamp,
          kind: 'tool_result',
          toolCallId: prev?.toolCallId,
          toolName: prev?.toolName ?? 'shell_command',
          filePath: prev?.filePath,
          toolOutput: output,
          toolOutputLength: output.length,
          isError,
          errorText: isError ? output.slice(0, 500) : undefined,
          cwd: state.cwd,
        }];
      }
    }
    if (pType === 'token_count') {
      const usage = extractCodexUsage(payload);
      if (usage) {
        return [{
          id: `codex-tok-${lineNumber}`,
          sessionId: state.sessionId,
          agent: 'codex',
          turnIndex: state.turnIndex,
          lineNumber,
          timestamp,
          kind: 'token_usage',
          usage,
          cwd: state.cwd,
        }];
      }
    }
    return [];
  }

  if (type === 'token_usage_record') {
    const usage = extractCodexUsage(payload);
    if (usage) {
      return [{
        id: `codex-tok-${lineNumber}`,
        sessionId: state.sessionId,
        agent: 'codex',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'token_usage',
        usage,
        cwd: state.cwd,
      }];
    }
    return [];
  }

  if (type !== 'response_item') {
    return [];
  }

  const itemType = typeof payload.type === 'string' ? payload.type : '';

  if (itemType === 'message') {
    const role = typeof payload.role === 'string' ? payload.role : '';
    if (role === 'user') {
      state.turnIndex += 1;
      return [{
        id: `codex-msg-${lineNumber}`,
        sessionId: state.sessionId,
        agent: 'codex',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'user_prompt',
        cwd: state.cwd,
      }];
    }
    if (role === 'assistant') {
      state.turnIndex += 1;
      return [{
        id: `codex-msg-${lineNumber}`,
        sessionId: state.sessionId,
        agent: 'codex',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'assistant_text',
        cwd: state.cwd,
      }];
    }
    return [];
  }

  if (itemType === 'function_call' || itemType === 'custom_tool_call') {
    state.turnIndex += 1;
    const callId = typeof payload.call_id === 'string' ? payload.call_id : `codex-call-${lineNumber}`;
    const toolName = typeof payload.name === 'string' ? payload.name : 'unknown_tool';
    const { obj, rawStr } = safeParseArguments(payload.arguments ?? payload.input);
    const filePath = extractCodexFilePath(toolName, obj, rawStr);
    state.toolCallById.set(callId, { toolName, filePath });

    return [{
      id: `codex-tc-${lineNumber}`,
      sessionId: state.sessionId,
      agent: 'codex',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'tool_call',
      toolCallId: callId,
      toolName,
      toolInput: obj,
      toolInputRaw: rawStr,
      filePath,
      isFileMutation: CODEX_MUTATION_TOOLS.has(toolName),
      isSubagentSpawn: CODEX_SUBAGENT_TOOLS.has(toolName),
      cwd: state.cwd,
    }];
  }

  if (itemType === 'function_call_output' || itemType === 'custom_tool_call_output') {
    const callId = typeof payload.call_id === 'string' ? payload.call_id : undefined;
    const prev = callId ? state.toolCallById.get(callId) : undefined;
    const rawOutput = typeof payload.output === 'string'
      ? payload.output
      : JSON.stringify(payload.output ?? '');
    const output = redactSecrets(rawOutput);
    const isError = detectCodexOutputError(output, payload);

    return [{
      id: `codex-tr-${lineNumber}`,
      sessionId: state.sessionId,
      agent: 'codex',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'tool_result',
      toolCallId: callId,
      toolName: prev?.toolName,
      filePath: prev?.filePath,
      toolOutput: output,
      toolOutputLength: output.length,
      isError,
      errorText: isError ? output.slice(0, 500) : undefined,
      cwd: state.cwd,
    }];
  }

  return [];
}
