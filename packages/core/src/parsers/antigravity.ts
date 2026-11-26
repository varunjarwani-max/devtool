import { NormalizedEvent, TokenUsage } from '../types.js';
import { redactObject, redactSecrets } from '../redact.js';

const ANTIGRAVITY_MUTATION_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const ANTIGRAVITY_SUBAGENT_TOOLS = new Set(['swarm', 'manage_subagents']);

export interface AntigravityParserState {
  sessionId: string;
  turnIndex: number;
  pendingToolCalls: Array<{ toolName: string; filePath?: string }>;
}

export function createAntigravityParserState(
  fallbackSessionId = 'unknown-antigravity'
): AntigravityParserState {
  return {
    sessionId: fallbackSessionId,
    turnIndex: 0,
    pendingToolCalls: [],
  };
}

function extractAntigravityFilePath(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  const candidate =
    args.TargetFile ??
    args.AbsolutePath ??
    args.file_path ??
    args.path ??
    args.filePath;
  if (typeof candidate === 'string' && candidate.length > 0) {
    return candidate.replace(/^"|"$/g, '');
  }
  return undefined;
}

function extractAntigravityUsage(record: Record<string, unknown>): TokenUsage | undefined {
  const inputTokens = typeof record.input_tokens === 'number' ? record.input_tokens : 0;
  const outputTokens = typeof record.output_tokens === 'number' ? record.output_tokens : 0;
  const cacheReadTokens = typeof record.cache_read_tokens === 'number' ? record.cache_read_tokens : 0;
  const totalTokens = inputTokens + outputTokens + cacheReadTokens;
  if (totalTokens === 0) return undefined;
  return {
    inputTokens,
    outputTokens,
    cacheCreationTokens: 0,
    cacheReadTokens,
    totalTokens,
  };
}

function detectAntigravityError(content: string, status?: string): boolean {
  if (status && status.toUpperCase() === 'ERROR') return true;
  if (/Command exited with code\s+[1-9]\d*/i.test(content)) return true;
  if (/^(?:Error|TypeError|SyntaxError|ENOENT):/m.test(content)) return true;
  return false;
}

/**
 * Parses a single Antigravity transcript.jsonl line into zero or more NormalizedEvents.
 * Based on observed real Antigravity logs:
 * - USER_INPUT, PLANNER_RESPONSE (with tool_calls + token counts), GENERIC (tool outputs),
 *   ERROR_MESSAGE, SYSTEM_MESSAGE, EPHEMERAL_MESSAGE, CHECKPOINT.
 * Tolerates unknown fields and malformed JSON.
 */
export function parseAntigravityLine(
  rawLine: string,
  lineNumber: number,
  state: AntigravityParserState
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
  const timestamp = typeof record.created_at === 'string' ? record.created_at : new Date(0).toISOString();
  const stepIndex = typeof record.step_index === 'number' ? record.step_index : lineNumber;
  const status = typeof record.status === 'string' ? record.status : undefined;
  const events: NormalizedEvent[] = [];

  if (type === 'USER_INPUT') {
    state.turnIndex += 1;
    state.pendingToolCalls = [];
    events.push({
      id: `ag-user-${stepIndex}`,
      sessionId: state.sessionId,
      agent: 'antigravity',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'user_prompt',
    });
    return events;
  }

  if (type === 'PLANNER_RESPONSE') {
    state.turnIndex += 1;
    const model = typeof record.model === 'string' ? record.model : undefined;
    const toolCalls = Array.isArray(record.tool_calls) ? record.tool_calls : [];

    toolCalls.forEach((tc, idx) => {
      if (!tc || typeof tc !== 'object') return;
      const call = tc as Record<string, unknown>;
      const toolName = typeof call.name === 'string' ? call.name : 'unknown_tool';
      const rawArgs = call.args && typeof call.args === 'object'
        ? redactObject(call.args as Record<string, unknown>)
        : undefined;
      const filePath = extractAntigravityFilePath(rawArgs);
      state.pendingToolCalls.push({ toolName, filePath });

      events.push({
        id: `ag-tc-${stepIndex}-${idx}`,
        sessionId: state.sessionId,
        agent: 'antigravity',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'tool_call',
        toolCallId: `ag-call-${stepIndex}-${idx}`,
        toolName,
        toolInput: rawArgs,
        toolInputRaw: rawArgs ? JSON.stringify(rawArgs) : undefined,
        filePath,
        isFileMutation: ANTIGRAVITY_MUTATION_TOOLS.has(toolName),
        isSubagentSpawn: ANTIGRAVITY_SUBAGENT_TOOLS.has(toolName),
        model,
      });
    });

    if (toolCalls.length === 0) {
      events.push({
        id: `ag-txt-${stepIndex}`,
        sessionId: state.sessionId,
        agent: 'antigravity',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'assistant_text',
        model,
      });
    }

    const usage = extractAntigravityUsage(record);
    if (usage) {
      events.push({
        id: `ag-usage-${stepIndex}`,
        sessionId: state.sessionId,
        agent: 'antigravity',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'token_usage',
        usage,
        model,
      });
    }
    return events;
  }

  if (type === 'GENERIC') {
    const rawContent = typeof record.content === 'string' ? record.content : '';
    const output = redactSecrets(rawContent);
    const pending = state.pendingToolCalls.shift();
    const isError = detectAntigravityError(output, status);

    events.push({
      id: `ag-tr-${stepIndex}`,
      sessionId: state.sessionId,
      agent: 'antigravity',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'tool_result',
      toolName: pending?.toolName,
      filePath: pending?.filePath,
      toolOutput: output,
      toolOutputLength: output.length,
      isError,
      errorText: isError ? output.slice(0, 500) : undefined,
    });
    return events;
  }

  if (type === 'ERROR_MESSAGE') {
    const rawContent = typeof record.content === 'string' ? record.content : 'Error';
    const output = redactSecrets(rawContent);
    events.push({
      id: `ag-err-${stepIndex}`,
      sessionId: state.sessionId,
      agent: 'antigravity',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'tool_result',
      toolOutput: output,
      toolOutputLength: output.length,
      isError: true,
      errorText: output.slice(0, 500),
    });
    return events;
  }

  return [];
}
