// Probes for the known defects listed in docs/evaluation.md.
// Run after `npm run build`:  node eval/probe-known-defects.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  redactSecrets,
  runDetectors,
  diagnoseSession,
  DEFAULT_THRESHOLDS,
  SessionWatcher,
  applyFixProposal,
} from '../packages/core/dist/src/index.js';

function redaction() {
  console.log('== redaction (leak = the secret survives redactSecrets) ==');
  const cases = [
    ['JSON "password" key', '{"password": "hunter2hunter2"}', 'hunter2hunter2'],
    ['JSON aws_secret_access_key key', '{"aws_secret_access_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}', 'wJalrXUtnFEMI'],
    ['X-API-Key header', 'curl -H "X-API-Key: abcd1234efgh5678ijkl" https://x.io', 'abcd1234efgh5678ijkl'],
    ['DB_PASS=', 'DB_PASS=correcthorsebattery', 'correcthorsebattery'],
    ['Authorization: Basic', 'Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ=', 'dXNlcjpwYXNzd29yZDEyMzQ'],
    ['mysql -pSECRET', 'mysql -u root -pS3cretPassw0rd mydb', 'S3cretPassw0rd'],
    ['sshpass -p', 'sshpass -p S3cretPassw0rd ssh user@host', 'S3cretPassw0rd'],
    ['SendGrid key', 'SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG', 'abcdefghijklmnopqrstuv'],
    ['Azure AccountKey', 'AccountName=foo;AccountKey=abcdEFGHijklMNOPqrstUVWXyz0123456789abcdEFGHijklMNOPqrstUVWXyz0123456789abcdEFGH==;', 'abcdEFGHijklMNOP'],
    ['DB URL with @ in password', 'postgres://user:p@ssw0rd@db.example.com:5432/app', 'ssw0rd@'],
  ];
  for (const [name, input, secret] of cases) {
    const out = redactSecrets(input);
    console.log(`${out.includes(secret) ? 'NOT FIXED (leaks)' : 'fixed'}`.padEnd(18), name.padEnd(32), '=>', out.slice(0, 90));
  }
}

function falseAlarms() {
  console.log('\n== false alarms (synthetic event sequences, shipped thresholds) ==');
  let ln = 0;
  const base = { sessionId: 's', agent: 'claude', timestamp: '' };
  const call = (toolName, input, extra = {}) => ({
    ...base, id: `c${++ln}`, turnIndex: ln, lineNumber: ln, kind: 'tool_call',
    toolName, toolInputRaw: JSON.stringify(input), toolInput: input, ...extra,
  });
  const result = (toolName, out) => ({
    ...base, id: `r${++ln}`, turnIndex: ln, lineNumber: ln, kind: 'tool_result',
    toolName, toolOutput: out, toolOutputLength: out.length,
  });
  const show = (name, events) => {
    const detections = runDetectors(events);
    const diagnosis = detections.length ? diagnoseSession(events, detections) : null;
    console.log(
      (detections.length ? 'NOT FIXED (alerts)' : 'fixed (no alert)').padEnd(19),
      name.padEnd(46),
      detections.length ? `${detections.map((d) => d.detectorId).join(',')} -> cause=${diagnosis?.cause}` : ''
    );
  };
  const big = 'x'.repeat(DEFAULT_THRESHOLDS.contextBloatOversizedResultChars + 10);
  show('context_bloat: two big reads of different files', [
    call('Read', { file_path: '/a.ts' }, { filePath: '/a.ts' }), result('Read', big),
    call('Read', { file_path: '/b.ts' }, { filePath: '/b.ts' }), result('Read', big),
  ]);
  const poll = [];
  for (let i = 0; i < 8; i += 1) poll.push(call('Bash', { command: 'gh run view 123 --json status' }), result('Bash', i < 7 ? 'in_progress' : 'completed'));
  show('repeated_tool_call: polling the same command x8', poll);
  const agents = [];
  for (let i = 0; i < 8; i += 1) agents.push(call('Task', { prompt: `explore area ${i}` }, { isSubagentSpawn: true }), result('Task', 'done'));
  show('wasteful_subagent: 8 distinct subagent tasks', agents);
  const reads = [];
  for (let i = 0; i < 6; i += 1) reads.push(call('Read', { file_path: '/a.ts' }, { filePath: '/a.ts' }), result('Read', 'ok'));
  show('re-reading one file x6 without edits', reads);
  const grep = [call('Bash', { command: "grep -rn 'y/N' src/" }), result('Bash', 'src/a.ts:3: // prompt [y/N]')];
  show("grep for 'y/N' (output contains [y/N])", [...grep, ...grep, ...grep, ...grep]);
}

function watcher() {
  console.log('\n== watcher ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-watch-'));
  const w = new SessionWatcher({ paths: [dir], fromBeginning: false });
  w.scanAndRead();
  const user = `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' }, uuid: '1', timestamp: '2026-01-01T00:00:00Z', sessionId: 's' })}\n`;
  fs.writeFileSync(path.join(dir, 'new.jsonl'), user + user);
  const first = w.scanAndRead().length;
  const second = w.scanAndRead().length;
  console.log(`${first === 2 ? 'fixed' : 'NOT FIXED'}`.padEnd(19), `new file created after start with 2 lines: events on 1st poll=${first}, 2nd poll=${second} (expected 2 on first)`);

  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-mb-'));
  const file = path.join(dir2, 'mb.jsonl');
  fs.writeFileSync(file, '');
  const w2 = new SessionWatcher({ paths: [dir2], fromBeginning: true });
  w2.scanAndRead();
  const line = Buffer.from(`${JSON.stringify({ type: 'assistant', uuid: '3', timestamp: '2026-01-01T00:00:00Z', sessionId: 's3', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo 日本語' } }] } })}\n`);
  const cut = line.indexOf(Buffer.from('本')) + 1;
  fs.appendFileSync(file, line.subarray(0, cut));
  const a = w2.scanAndRead();
  fs.appendFileSync(file, line.subarray(cut));
  const b = w2.scanAndRead();
  const raw = [...a, ...b].find((e) => e.kind === 'tool_call')?.toolInputRaw ?? '';
  console.log(`${raw.includes('日本語') ? 'fixed' : 'NOT FIXED'}`.padEnd(19), `multibyte char split across polls: parsed input=${raw}`);
}

function staleFix() {
  console.log('\n== stale fix content ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-fix-'));
  const target = path.join(dir, 'settings.json');
  fs.writeFileSync(target, '{"a":1}');
  const proposal = { kind: 'file_edit', title: 'x', targetFile: target, newContent: '{"a":1,"fix":true}\n' };
  fs.writeFileSync(target, '{"a":1,"editedAfterProposal":true}');
  applyFixProposal(proposal, { approved: true });
  const after = fs.readFileSync(target, 'utf8');
  console.log(`${after.includes('editedAfterProposal') ? 'fixed' : 'NOT FIXED'}`.padEnd(19), `edit made after the proposal was generated is ${after.includes('editedAfterProposal') ? 'kept' : 'overwritten'}: ${after.trim()}`);
}

redaction();
falseAlarms();
watcher();
staleFix();
