import { NormalizedEvent, TokenUsage } from '../types.js';
import { redactObject, redactSecrets } from '../redact.js';

const FILE_MUTATION_TOOLS = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'apply_patch',
  'write_file',
  'edit_file',
]);

const SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'Subagent']);

function extractFilePath(toolName: string | undefined, input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  const candidate =
    input.file_path ??
    input.filePath ??
    input.path ??
    input.target_file ??
    input.notebook_path;
  if (typeof candidate === 'string' && candidate.length > 0) {
    return candidate;
  }
  if (toolName === 'Bash' && typeof input.command === 'string') {
    return undefined;
  }
  return undefined;
}

function extractUsage(rawUsage: unknown): TokenUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object') return undefined;
  const u = rawUsage as Record<string, unknown>;
  const inputTokens = typeof u.input_tokens === 'number' ? u.input_tokens : 0;
  const outputTokens = typeof u.output_tokens === 'number' ? u.output_tokens : 0;
  const cacheCreationTokens = typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : 0;
  const cacheReadTokens = typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : 0;
  const totalTokens = inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens;
  if (totalTokens === 0) return undefined;
  return {
    inputTokens,
    outputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    totalTokens,
  };
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object') {
          const b = block as Record<string, unknown>;
          if (typeof b.text === 'string') return b.text;
          if (typeof b.content === 'string') return b.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

export interface ClaudeParserState {
  sessionId: string;
  turnIndex: number;
  toolCallById: Map<string, { toolName: string; filePath?: string }>;
  countedMessageIds: Set<string>;
}

export function createClaudeParserState(fallbackSessionId = 'unknown-claude'): ClaudeParserState {
  return {
    sessionId: fallbackSessionId,
    turnIndex: 0,
    toolCallById: new Map(),
    countedMessageIds: new Set(),
  };
}

/**
 * Parses a single Claude Code JSONL line into zero or more NormalizedEvents.
 * Tolerates unknown fields, missing optional fields, and malformed JSON.
 * Deduplicates token_usage by message.id so split assistant lines are counted once.
 */
export function parseClaudeLine(
  rawLine: string,
  lineNumber: number,
  state: ClaudeParserState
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

  if (typeof record.sessionId === 'string' && record.sessionId.length > 0) {
    state.sessionId = record.sessionId;
  }

  const type = typeof record.type === 'string' ? record.type : 'unknown';
  const timestamp = typeof record.timestamp === 'string' ? record.timestamp : new Date(0).toISOString();
  const baseUuid = typeof record.uuid === 'string' ? record.uuid : `line-${lineNumber}`;
  const cwd = typeof record.cwd === 'string' ? record.cwd : undefined;
  const events: NormalizedEvent[] = [];

  if (type === 'system') {
    const subtype = typeof record.subtype === 'string' ? record.subtype : 'system';
    const isError = subtype === 'api_error' || subtype === 'error';
    events.push({
      id: baseUuid,
      sessionId: state.sessionId,
      agent: 'claude',
      turnIndex: state.turnIndex,
      lineNumber,
      timestamp,
      kind: 'system',
      isError,
      errorText: isError ? redactSecrets(String(record.error ?? record.message ?? subtype)) : undefined,
      cwd,
    });
    return events;
  }

  const message = record.message && typeof record.message === 'object'
    ? (record.message as Record<string, unknown>)
    : undefined;

  if (type === 'user') {
    const content = message?.content ?? record.content;
    if (typeof content === 'string') {
      state.turnIndex += 1;
      events.push({
        id: baseUuid,
        sessionId: state.sessionId,
        agent: 'claude',
        turnIndex: state.turnIndex,
        lineNumber,
        timestamp,
        kind: 'user_prompt',
        cwd,
      });
      return events;
    }

    if (Array.isArray(content)) {
      let hasUserText = false;
      content.forEach((block, idx) => {
        if (!block || typeof block !== 'object') return;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_result') {
          const toolCallId = typeof b.tool_use_id === 'string' ? b.tool_use_id : undefined;
          const prev = toolCallId ? state.toolCallById.get(toolCallId) : undefined;
          const outputText = redactSecrets(extractTextContent(b.content));
          const isError = b.is_error === true;
          events.push({
            id: `${baseUuid}-tr-${idx}`,
            sessionId: state.sessionId,
            agent: 'claude',
            turnIndex: state.turnIndex,
            lineNumber,
            timestamp,
            kind: 'tool_result',
            toolCallId,
            toolName: prev?.toolName,
            filePath: prev?.filePath,
            toolOutput: outputText,
            toolOutputLength: outputText.length,
            isError,
            errorText: isError ? outputText.slice(0, 500) : undefined,
            cwd,
          });
        } else if (b.type === 'text' && !hasUserText) {
          hasUserText = true;
          state.turnIndex += 1;
          events.push({
            id: `${baseUuid}-ut-${idx}`,
            sessionId: state.sessionId,
            agent: 'claude',
            turnIndex: state.turnIndex,
            lineNumber,
            timestamp,
            kind: 'user_prompt',
            cwd,
          });
        }
      });
    }
    return events;
  }

  if (type === 'assistant') {
    state.turnIndex += 1;
    const model = typeof message?.model === 'string' ? message.model : undefined;
    const messageId = typeof message?.id === 'string' ? message.id : undefined;
    const usage = extractUsage(message?.usage);
    const content = message?.content;

    if (Array.isArray(content)) {
      content.forEach((block, idx) => {
        if (!block || typeof block !== 'object') return;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_use') {
          const toolCallId = typeof b.id === 'string' ? b.id : `${baseUuid}-tc-${idx}`;
          const toolName = typeof b.name === 'string' ? b.name : 'unknown_tool';
          const rawInput = b.input && typeof b.input === 'object'
            ? redactObject(b.input as Record<string, unknown>)
            : undefined;
          const filePath = extractFilePath(toolName, rawInput);
          state.toolCallById.set(toolCallId, { toolName, filePath });

          events.push({
            id: `${baseUuid}-tc-${idx}`,
            sessionId: state.sessionId,
            agent: 'claude',
            turnIndex: state.turnIndex,
            lineNumber,
            timestamp,
            kind: 'tool_call',
            toolCallId,
            toolName,
            toolInput: rawInput,
            toolInputRaw: rawInput ? JSON.stringify(rawInput) : undefined,
            filePath,
            isFileMutation: FILE_MUTATION_TOOLS.has(toolName),
            isSubagentSpawn: SUBAGENT_TOOLS.has(toolName),
            cwd,
            model,
          });
        } else if (b.type === 'text') {
          events.push({
            id: `${baseUuid}-txt-${idx}`,
            sessionId: state.sessionId,
            agent: 'claude',
            turnIndex: state.turnIndex,
            lineNumber,
            timestamp,
            kind: 'assistant_text',
            cwd,
            model,
          });
        }
      });
    }

    if (usage) {
      const alreadyCounted = messageId ? state.countedMessageIds.has(messageId) : false;
      if (!alreadyCounted) {
        if (messageId) {
          state.countedMessageIds.add(messageId);
        }
        events.push({
          id: `${baseUuid}-usage`,
          sessionId: state.sessionId,
          agent: 'claude',
          turnIndex: state.turnIndex,
          lineNumber,
          timestamp,
          kind: 'token_usage',
          usage,
          cwd,
          model,
        });
      }
    }
  }

  return events;
}
