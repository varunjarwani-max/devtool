// Synthetic fixture (hand-written, labelled synthetic) modelled on the real
// Gemini CLI record shape observed in SWE-chat: messages[].toolCalls[].result[].functionResponse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adaptGeminiSession, isGeminiDocument } from './gemini-to-claude.mjs';
import { parseSessionContent } from '../../../packages/core/dist/src/index.js';

const doc = {
  sessionId: 'syn-gemini-1',
  startTime: '2026-01-01T00:00:00.000Z',
  messages: [
    { id: 'u1', timestamp: '2026-01-01T00:00:00.000Z', type: 'user', content: [{ text: 'fix the test' }] },
    {
      id: 'g1', timestamp: '2026-01-01T00:00:01.000Z', type: 'gemini', content: 'Running tests.', model: 'gemini-x',
      tokens: { input: 100, output: 10, cached: 40, thoughts: 5, tool: 0, total: 115 },
      toolCalls: [
        { id: 'sh1', name: 'run_shell_command', args: { command: 'npm test' }, status: 'success',
          result: [{ functionResponse: { id: 'sh1', name: 'run_shell_command', response: { output: 'Output: 1 failing\nExit Code: 1\nProcess Group PGID: 9' } } }] },
        { id: 'rp1', name: 'replace', args: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, status: 'error',
          result: [{ functionResponse: { id: 'rp1', name: 'replace', response: { error: 'Failed to edit, 0 occurrences found' } } }] },
        { id: 'rd1', name: 'read_file', args: { file_path: 'src/a.ts' }, status: 'success',
          result: [{ functionResponse: { id: 'rd1', name: 'read_file', response: { output: 'const a = 1;' } } }] },
      ],
    },
  ],
};

test('adapts a Gemini CLI document into events the Claude parser reads', () => {
  const raw = JSON.stringify(doc, null, 2);
  assert.equal(isGeminiDocument(raw), true);
  const res = adaptGeminiSession(raw);
  assert.equal(res.ok, true);
  assert.equal(res.toolCalls, 3);
  const { format, events } = parseSessionContent(res.lines.join('\n'), 'x.jsonl');
  assert.equal(format, 'claude');
  const calls = events.filter((e) => e.kind === 'tool_call');
  const results = events.filter((e) => e.kind === 'tool_result');
  assert.deepEqual(calls.map((c) => c.toolName), ['Bash', 'Edit', 'Read']);
  assert.equal(calls[1].isFileMutation, true);
  assert.equal(calls[1].filePath, 'src/a.ts');
  assert.deepEqual(results.map((r) => r.isError), [true, true, false]);
  assert.equal(results[0].toolName, 'Bash');
  const usage = events.find((e) => e.kind === 'token_usage');
  assert.equal(usage.usage.inputTokens, 100);
  assert.equal(usage.usage.cacheReadTokens, 40);
  assert.equal(usage.usage.outputTokens, 15);
});

test('adapts the newer Gemini CLI JSONL variant, last version of each message id wins', () => {
  const g1partial = { ...doc.messages[1], toolCalls: undefined };
  const jsonl = [
    { sessionId: 'syn-gemini-2', projectHash: 'h', startTime: doc.startTime, lastUpdated: doc.startTime, kind: 'main' },
    doc.messages[0],
    { $set: { lastUpdated: '2026-01-01T00:00:01.000Z' } },
    g1partial,
    { id: 'i1', timestamp: doc.startTime, type: 'info', content: 'note' },
    doc.messages[1],
  ].map((o) => JSON.stringify(o)).join('\n');
  const res = adaptGeminiSession(jsonl);
  assert.equal(res.ok, true);
  assert.equal(res.toolCalls, 3);
  const { events } = parseSessionContent(res.lines.join('\n'), 'x.jsonl');
  assert.equal(events.filter((e) => e.kind === 'tool_call').length, 3);
  assert.equal(events.filter((e) => e.kind === 'user_prompt').length, 1);
});

test('rejects non-Gemini input with a reason', () => {
  assert.deepEqual(adaptGeminiSession('{"type":"user"}\n{"type":"assistant"}'), { ok: false, reason: 'not_gemini_json_or_jsonl' });
  assert.deepEqual(adaptGeminiSession('{"foo":1}'), { ok: false, reason: 'no_messages_array' });
  assert.equal(isGeminiDocument('{"type":"session_meta","payload":{}}\n{"type":"x"}'), false);
});
