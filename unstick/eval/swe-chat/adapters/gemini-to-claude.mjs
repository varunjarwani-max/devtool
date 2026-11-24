// Converts a Gemini CLI session (one JSON document: {sessionId, messages:[...]})
// into Claude Code JSONL lines, the shape Unstick's Claude parser already reads.
// Detectors are untouched; only record shape and tool names are translated.

const TOOL_NAME_MAP = {
  run_shell_command: 'Bash',
  read_file: 'Read',
  write_file: 'Write',
  replace: 'Edit',
  glob: 'Glob',
  grep_search: 'Grep',
  search_file_content: 'Grep',
  list_directory: 'LS',
  web_fetch: 'WebFetch',
  google_web_search: 'WebSearch',
};

const SHELL_NONZERO_EXIT = /^Exit Code:\s*(?!0\b)-?\d+/m;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
  return '';
}

function toolOutput(tc) {
  const parts = Array.isArray(tc.result) ? tc.result : [];
  const chunks = [];
  for (const p of parts) {
    const resp = p?.functionResponse?.response;
    if (!resp) continue;
    if (typeof resp.output === 'string') chunks.push(resp.output);
    else if (typeof resp.error === 'string') chunks.push(resp.error);
    else chunks.push(JSON.stringify(resp));
  }
  if (chunks.length === 0 && typeof tc.resultDisplay === 'string') chunks.push(tc.resultDisplay);
  return chunks.join('\n');
}

/**
 * @param {string} raw  file contents
 * @returns {{ ok: true, lines: string[], toolCalls: number } | { ok: false, reason: string }}
 */
// Newer Gemini CLI builds write JSONL: a header line {sessionId, startTime, ...},
// message lines {id, type, ...} where a later line with the same id supersedes
// the earlier one (it carries completed toolCalls), and {"$set": {lastUpdated}}.
function parseGeminiJsonl(raw) {
  let header;
  const byId = new Map();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { return undefined; }
    if (!o || typeof o !== 'object') continue;
    if ('$set' in o) continue;
    if (!header && typeof o.sessionId === 'string' && !('type' in o)) { header = o; continue; }
    if (typeof o.id === 'string' && typeof o.type === 'string') byId.set(o.id, o);
    else if (typeof o.type === 'string') byId.set(`anon-${byId.size}`, o);
  }
  if (!header) return undefined;
  return { ...header, messages: [...byId.values()] };
}

export function adaptGeminiSession(raw) {
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    doc = parseGeminiJsonl(raw);
    if (!doc) return { ok: false, reason: 'not_gemini_json_or_jsonl' };
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.messages)) {
    return { ok: false, reason: 'no_messages_array' };
  }
  const sessionId = typeof doc.sessionId === 'string' ? doc.sessionId : 'gemini-session';
  const lines = [];
  let toolCalls = 0;
  doc.messages.forEach((m, i) => {
    if (!m || typeof m !== 'object') return;
    const ts = typeof m.timestamp === 'string' ? m.timestamp : doc.startTime;
    const uuid = typeof m.id === 'string' ? m.id : `gemini-${i}`;
    if (m.type === 'user') {
      lines.push(JSON.stringify({ type: 'user', sessionId, uuid, timestamp: ts, message: { role: 'user', content: textOf(m.content) } }));
      return;
    }
    if (m.type !== 'gemini') return;
    const content = [];
    const text = textOf(m.content);
    if (text) content.push({ type: 'text', text });
    const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
    calls.forEach((tc, j) => {
      content.push({
        type: 'tool_use',
        id: typeof tc.id === 'string' ? tc.id : `${uuid}-tc-${j}`,
        name: TOOL_NAME_MAP[tc.name] ?? String(tc.name ?? 'unknown_tool'),
        input: tc.args && typeof tc.args === 'object' ? tc.args : {},
      });
    });
    const t = m.tokens && typeof m.tokens === 'object' ? m.tokens : undefined;
    const usage = t
      ? {
          input_tokens: Number(t.input) || 0,
          output_tokens: (Number(t.output) || 0) + (Number(t.thoughts) || 0),
          cache_read_input_tokens: Number(t.cached) || 0,
        }
      : undefined;
    lines.push(JSON.stringify({
      type: 'assistant', sessionId, uuid, timestamp: ts,
      message: { id: uuid, model: m.model, role: 'assistant', content, ...(usage ? { usage } : {}) },
    }));
    if (calls.length > 0) {
      const results = calls.map((tc, j) => {
        const out = toolOutput(tc);
        const shellFailed = tc.name === 'run_shell_command' && SHELL_NONZERO_EXIT.test(out);
        return {
          type: 'tool_result',
          tool_use_id: typeof tc.id === 'string' ? tc.id : `${uuid}-tc-${j}`,
          content: out,
          is_error: tc.status === 'error' || tc.status === 'cancelled' || shellFailed,
        };
      });
      toolCalls += calls.length;
      lines.push(JSON.stringify({ type: 'user', sessionId, uuid: `${uuid}-results`, timestamp: ts, message: { role: 'user', content: results } }));
    }
  });
  if (toolCalls === 0 && lines.length === 0) return { ok: false, reason: 'empty_session' };
  return { ok: true, lines, toolCalls };
}

export function isGeminiDocument(raw) {
  const head = raw.slice(0, 400).trimStart();
  return head.startsWith('{') && /"messages"\s*:/.test(raw.slice(0, 200000)) && /"sessionId"\s*:/.test(head) && !head.includes('\n{"');
}
