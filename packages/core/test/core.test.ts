import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  applyFixProposal,
  DEFAULT_LLM_CONFIG,
  diagnoseSession,
  generateFixProposals,
  parseSessionContent,
  prepareLlmDiagnosisPayload,
  redactSecrets,
  runDetectors,
  runOptionalLlmDiagnosis,
  runReplayHarness,
  SavingsTracker,
  SessionWatcher,
} from '../src/index.js';

describe('redactSecrets (clearly fake secrets)', () => {
  it('redacts all 15 fake secret types without leaking', () => {
    const fakeSecrets = [
      'sk-proj-fake1234567890abcdef1234567890',
      'sk_live_FAKE51234567890abcdef1234',
      'ghp_FAKEabcdefghijklmnopqrstuvwxyz123456',
      'AIzaSyFAKE1234567890abcdefghijklmno',
      'AKIAFAKE123456789012',
      'xoxb-1234567890-1234567890-FAKEtoken123',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlMTIzIn0.fakesignature123456',
      'postgres://dbuser:fakeDbPass123@db.example.com:5432/app',
      'mysql://root:fakeMysqlPass99@localhost:3306/prod',
      '--password fakeCliPassWord123',
      'curl -u fakeUser:fakeCurlPass88 https://api.example.com',
      'Authorization: Bearer fakeBearerToken1234567890',
      'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYFAKEKEY123',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAfakekeydata\n-----END RSA PRIVATE KEY-----',
      'OPENAI_API_KEY=sk-ant-fake99999999999999999999',
    ];

    const sensitiveTokens = [
      'sk-proj-fake1234567890abcdef1234567890',
      'sk_live_FAKE51234567890abcdef1234',
      'ghp_FAKEabcdefghijklmnopqrstuvwxyz123456',
      'AIzaSyFAKE1234567890abcdefghijklmno',
      'AKIAFAKE123456789012',
      'xoxb-1234567890-1234567890-FAKEtoken123',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlMTIzIn0.fakesignature123456',
      'fakeDbPass123',
      'fakeMysqlPass99',
      'fakeCliPassWord123',
      'fakeCurlPass88',
      'fakeBearerToken1234567890',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYFAKEKEY123',
      'MIIEowIBAAKCAQEAfakekeydata',
      'sk-ant-fake99999999999999999999',
    ];

    const combined = fakeSecrets.join('\n');
    const clean = redactSecrets(combined);
    for (const secret of sensitiveTokens) {
      assert.equal(clean.includes(secret), false, `Leaked fake secret: ${secret}`);
    }
  });
});

describe('Claude & Codex Parsers', () => {
  it('counts usage once per message.id across split log lines (10 msgs = 201,050 tokens)', () => {
    const lines: string[] = [];
    for (let m = 1; m <= 10; m += 1) {
      const usage = { input_tokens: 15000, output_tokens: 105, cache_read_input_tokens: 5000 };
      const msgId = `msg_split_${m}`;
      lines.push(
        JSON.stringify({
          type: 'assistant',
          uuid: `u-${m}-1`,
          sessionId: 'split-s',
          message: { id: msgId, model: 'claude-sonnet-4', content: [{ type: 'thinking', thinking: '...' }], usage },
        })
      );
      lines.push(
        JSON.stringify({
          type: 'assistant',
          uuid: `u-${m}-2`,
          sessionId: 'split-s',
          message: { id: msgId, model: 'claude-sonnet-4', content: [{ type: 'text', text: 'Working...' }], usage },
        })
      );
      lines.push(
        JSON.stringify({
          type: 'assistant',
          uuid: `u-${m}-3`,
          sessionId: 'split-s',
          message: { id: msgId, model: 'claude-sonnet-4', content: [{ type: 'tool_use', id: `tc-${m}`, name: 'Read', input: { file_path: `src/f${m}.ts` } }], usage },
        })
      );
    }

    const { events } = parseSessionContent(lines.join('\n'), 'split.jsonl');
    const total = events
      .filter((e) => e.kind === 'token_usage' && e.usage)
      .reduce((acc, e) => acc + (e.usage ? e.usage.totalTokens : 0), 0);
    assert.equal(total, 201050);
  });

  it('parses Antigravity transcript.jsonl (USER_INPUT, PLANNER_RESPONSE, GENERIC, ERROR_MESSAGE)', () => {
    const jsonl = [
      JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: "2026-11-24T00:00:00Z", content: "Run tests" }),
      JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", created_at: "2026-11-24T00:00:01Z", model: "claude-sonnet-4-6", input_tokens: 1000, cache_read_tokens: 500, output_tokens: 100, tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }] }),
      JSON.stringify({ step_index: 2, source: "MODEL", type: "GENERIC", created_at: "2026-11-24T00:00:02Z", content: "Command exited with code 1.\nFAIL" }),
      JSON.stringify({ step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", created_at: "2026-11-24T00:00:03Z", tool_calls: [{ name: "edit_file", args: { TargetFile: "src/a.ts" } }] }),
    ].join("\n");
    const { format, events } = parseSessionContent(jsonl, "transcript.jsonl");
    assert.equal(format, "antigravity");
    const calls = events.filter((e) => e.kind === "tool_call");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].isFileMutation, true);
    assert.equal(calls[1].filePath, "src/a.ts");
    const res = events.find((e) => e.kind === "tool_result");
    assert.equal(res?.toolName, "run_command");
    assert.equal(res?.isError, true);
    const usage = events.find((e) => e.kind === "token_usage");
    assert.equal(usage?.usage?.totalTokens, 1600);
  });

  it('parses Codex rollout JSONL including apply_patch and exit codes', () => {
    const jsonl = [
      '{"timestamp":"2026-11-23T10:00:00Z","type":"session_meta","payload":{"id":"codex-1","cwd":"/tmp/repo","cli_version":"0.153.4","extra_unknown":"ok"}}',
      '{"timestamp":"2026-11-23T10:00:01Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}',
      '{"timestamp":"2026-11-23T10:00:02Z","type":"response_item","payload":{"type":"function_call","call_id":"c1","name":"exec_command","arguments":"{\\"cmd\\":\\"pytest\\"}"}}',
      '{"timestamp":"2026-11-23T10:00:04Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"Exit code: 1\\nAssertionError"}}',
      '{"timestamp":"2026-11-23T10:00:05Z","type":"response_item","payload":{"type":"custom_tool_call","call_id":"c2","name":"apply_patch","input":"*** Update File: src/main.py\\n@@ -1 +1 @@\\n-a=1\\n+a=2"}}',
    ].join('\n');

    const { format, events } = parseSessionContent(jsonl, 'rollout-1.jsonl');
    assert.equal(format, 'codex');
    const calls = events.filter((e) => e.kind === 'tool_call');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].isFileMutation, true);
    assert.equal(calls[1].filePath, 'src/main.py');
    const res = events.find((e) => e.kind === 'tool_result');
    assert.equal(res?.isError, true);
  });
});

describe('Detectors, Diagnosis, Fixes & Safety', () => {
  it('merges strict JSON settings.json preserving permissions/hooks without CI=true and creates backup', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstick-test-'));
    try {
      const settingsDir = path.join(dir, '.claude');
      fs.mkdirSync(settingsDir, { recursive: true });
      const settingsPath = path.join(settingsDir, 'settings.json');
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ permissions: { allow: ['Bash'] }, hooks: { PreToolUse: [] } }, null, 2) + '\n',
        'utf8'
      );

      const lines = [
        `{"type":"user","uuid":"u0","sessionId":"s-wait","cwd":"${dir}","message":{"role":"user","content":"Check recent commits"}}`,
      ];
      for (let i = 1; i <= 3; i += 1) {
        lines.push(
          `{"type":"assistant","uuid":"a${i}","sessionId":"s-wait","message":{"id":"mw${i}","content":[{"type":"tool_use","id":"tc${i}","name":"Bash","input":{"command":"git log -n 5"}}],"usage":{"input_tokens":2000,"output_tokens":100}}}`
        );
        lines.push(
          `{"type":"user","uuid":"ur${i}","sessionId":"s-wait","message":{"content":[{"type":"tool_result","tool_use_id":"tc${i}","is_error":true,"content":"commit abc\\n(END)\\n"}]}}`
        );
      }

      const { format, events } = parseSessionContent(lines.join('\n'), 's-wait.jsonl');
      const detections = runDetectors(events);
      assert.ok(detections.length > 0);

      const diagnosis = diagnoseSession(events, detections);
      assert.ok(diagnosis !== null);
      assert.equal(diagnosis.cause, 'waiting_for_input');

      const proposals = generateFixProposals(diagnosis, { cwd: dir, agent: format });
      const envFix = proposals.find((p) => p.targetFile?.endsWith('settings.json'));
      assert.ok(envFix);
      assert.ok(envFix.diff?.includes('GIT_PAGER'));
      assert.equal(envFix.newContent?.includes('"CI"'), false);

      assert.throws(() => applyFixProposal(envFix, { approved: false }));

      const applied = applyFixProposal(envFix, { approved: true });
      assert.equal(applied.applied, true);
      assert.ok(applied.backupFile && fs.existsSync(applied.backupFile));
      const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      assert.equal(updated.env.GIT_PAGER, 'cat');
      assert.equal(updated.env.PAGER, 'cat');
      assert.equal(updated.env.CI, undefined);
      assert.deepEqual(updated.permissions, { allow: ['Bash'] });
      assert.deepEqual(updated.hooks, { PreToolUse: [] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to auto-edit invalid JSONC .claude/settings.json and shows manual instructions', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstick-jsonc-'));
    try {
      const settingsDir = path.join(dir, '.claude');
      fs.mkdirSync(settingsDir, { recursive: true });
      const settingsPath = path.join(settingsDir, 'settings.json');
      const original = '{\n  // comment\n  "permissions": { "allow": ["Bash"], }\n}\n';
      fs.writeFileSync(settingsPath, original, 'utf8');

      const lines = [
        `{"type":"user","uuid":"u0","sessionId":"s-jsonc","cwd":"${dir}","message":{"role":"user","content":"Check log"}}`,
      ];
      for (let i = 1; i <= 3; i += 1) {
        lines.push(
          `{"type":"assistant","uuid":"a${i}","sessionId":"s-jsonc","message":{"id":"mj${i}","content":[{"type":"tool_use","id":"tc${i}","name":"Bash","input":{"command":"git log"}}]}}`
        );
        lines.push(
          `{"type":"user","uuid":"ur${i}","sessionId":"s-jsonc","message":{"content":[{"type":"tool_result","tool_use_id":"tc${i}","is_error":true,"content":"(END)"}]}}`
        );
      }

      const { format, events } = parseSessionContent(lines.join('\n'), 's-jsonc.jsonl');
      const detections = runDetectors(events);
      const diagnosis = diagnoseSession(events, detections);
      assert.ok(diagnosis !== null);
      const proposals = generateFixProposals(diagnosis, { cwd: dir, agent: format });
      assert.equal(proposals.some((p) => p.targetFile?.endsWith('settings.json')), false);
      assert.ok(proposals.some((p) => p.title.includes('Manual edit required')));
      assert.equal(fs.readFileSync(settingsPath, 'utf8'), original);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses optional LLM tier when disabled or unconfirmed and redacts payload', async () => {
    const { events } = parseSessionContent(
      '{"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"1","name":"Bash","input":{"command":"API_KEY=sk-proj-secret1234567890abcd npm test"}}]}}',
      's.jsonl'
    );
    const payload = prepareLlmDiagnosisPayload(events, [], { ...DEFAULT_LLM_CONFIG, enabled: true });
    assert.ok(!payload.excerpt.includes('sk-proj-secret1234567890abcd'));
    await assert.rejects(() => runOptionalLlmDiagnosis(payload, DEFAULT_LLM_CONFIG, true));
    await assert.rejects(() =>
      runOptionalLlmDiagnosis(payload, { ...DEFAULT_LLM_CONFIG, enabled: true }, false)
    );
  });

  it('uses the AI Gateway key and base URL for confirmed optional diagnoses', async () => {
    const previousKey = process.env.AI_GATEWAY_API_KEY;
    const previousModel = process.env.AI_GATEWAY_MODEL;
    const previousFetch = globalThis.fetch;
    process.env.AI_GATEWAY_API_KEY = 'gw_test_key';
    process.env.AI_GATEWAY_MODEL = 'test/model';
    let requestUrl = '';
    let requestAuthorization = '';
    let requestModel = '';
    globalThis.fetch = async (input, init) => {
      requestUrl = String(input);
      requestAuthorization = new Headers(init?.headers).get('authorization') ?? '';
      const body = JSON.parse(String(init?.body)) as { model: string };
      requestModel = body.model;
      return Response.json({ choices: [{ message: { content: 'Diagnosis' } }] });
    };

    try {
      const config = { ...DEFAULT_LLM_CONFIG, enabled: true };
      const payload = prepareLlmDiagnosisPayload([], [], config);
      assert.equal(config.provider, 'vercel-ai-gateway');
      assert.equal(payload.model, 'test/model');
      assert.equal(await runOptionalLlmDiagnosis(payload, config, true), 'Diagnosis');
      assert.equal(requestUrl, 'https://ai-gateway.vercel.sh/v1/chat/completions');
      assert.equal(requestAuthorization, 'Bearer gw_test_key');
      assert.equal(requestModel, 'test/model');

      delete process.env.AI_GATEWAY_MODEL;
      const noModel = prepareLlmDiagnosisPayload([], [], config);
      await assert.rejects(runOptionalLlmDiagnosis(noModel, config, true), /Missing model/);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
      else process.env.AI_GATEWAY_API_KEY = previousKey;
      if (previousModel === undefined) delete process.env.AI_GATEWAY_MODEL;
      else process.env.AI_GATEWAY_MODEL = previousModel;
    }
  });

  it('replays window-format labels, reporting missing and skipped entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstick-windows-'));
    try {
      let evalDir = path.dirname(new URL(import.meta.url).pathname);
      while (!fs.existsSync(path.join(evalDir, 'eval', 'fixtures11'))) evalDir = path.dirname(evalDir);
      evalDir = path.join(evalDir, 'eval');
      const stuck = fs.readFileSync(path.join(evalDir, 'sessions', 'syn_claude_pager_stuck.jsonl'), 'utf8');
      const healthy = fs.readFileSync(path.join(evalDir, 'fixtures11', '04_healthy_readonly_25_reads.jsonl'), 'utf8');
      const sessions = path.join(dir, 'spotcheck-sessions');
      fs.mkdirSync(sessions);
      fs.writeFileSync(path.join(sessions, 'stuck.jsonl'), stuck);
      fs.writeFileSync(path.join(sessions, 'healthy.jsonl'), healthy);
      const win = (id: string, file: string, text: string, label: string) => ({
        id,
        session_id: id,
        file,
        start_line: 1,
        end_line: text.split('\n').length,
        label,
        expectedCause: null,
      });
      fs.writeFileSync(
        path.join(dir, 'labels.json'),
        JSON.stringify({
          windows: [
            win('w-stuck', 'stuck.jsonl', stuck, 'STUCK'),
            win('w-healthy', 'healthy.jsonl', healthy, 'HEALTHY'),
            win('w-missing', 'absent.jsonl', stuck, 'HEALTHY'),
            win('w-unsure', 'stuck.jsonl', stuck, 'UNSURE'),
          ],
        })
      );
      const report = runReplayHarness(path.join(dir, 'labels.json'));
      assert.deepEqual(report.results.map((r) => r.id).sort(), ['w-healthy', 'w-stuck']);
      assert.deepEqual(report.missing.map((m) => m.id), ['w-missing']);
      assert.deepEqual(report.skipped.map((m) => m.id), ['w-unsure']);
      assert.deepEqual(report.noToolCallEntries, []);
      assert.equal(report.results.find((r) => r.id === 'w-stuck')?.outcome, 'TP');
      assert.equal(report.results.find((r) => r.id === 'w-healthy')?.outcome, 'TN');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tails incremental appends cleanly with SessionWatcher', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstick-watch-'));
    try {
      const logFile = path.join(dir, 'sess.jsonl');
      fs.writeFileSync(
        logFile,
        '{"type":"user","uuid":"u1","sessionId":"w1","message":{"role":"user","content":"Hi"}}\n',
        'utf8'
      );
      const watcher = new SessionWatcher({ paths: [dir], fromBeginning: true });
      const first = watcher.scanAndRead();
      assert.equal(first.length, 1);

      fs.appendFileSync(logFile, '{"type":"assistant","uuid":"a1",', 'utf8');
      assert.equal(watcher.scanAndRead().length, 0);

      fs.appendFileSync(
        logFile,
        '"sessionId":"w1","message":{"content":[{"type":"text","text":"Hello"}]}}\n',
        'utf8'
      );
      const third = watcher.scanAndRead();
      assert.equal(third.length, 1);
      assert.equal(third[0].kind, 'assistant_text');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records file_edit fixes as future_sessions with 0 current-session savings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unstick-sav-'));
    try {
      const tracker = new SavingsTracker(path.join(dir, 'savings.jsonl'));
      tracker.record({
        sessionId: 's1',
        agent: 'claude',
        cause: 'waiting_for_input',
        confidence: 0.85,
        accepted: true,
        fixKind: 'file_edit',
        estimatedTokensSaved: 10000,
        estimatedUsdSaved: 0.06,
      });
      tracker.record({
        sessionId: 's2',
        agent: 'claude',
        cause: 'bloated_context',
        confidence: 0.8,
        accepted: true,
        fixKind: 'slash_command',
        estimatedTokensSaved: 5000,
        estimatedUsdSaved: 0.015,
      });
      const summary = tracker.getSummary();
      assert.equal(summary.totalAlerts, 2);
      assert.equal(summary.acceptedCount, 2);
      assert.equal(summary.futureSessionFixesApplied, 1);
      assert.equal(summary.estimatedCurrentSessionTokensSaved, 5000);
      assert.equal(summary.estimatedCurrentSessionUsdSaved, 0.015);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
