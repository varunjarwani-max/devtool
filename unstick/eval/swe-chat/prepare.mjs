// Stage 1 of redaction + format adaptation.
// For every sampled session: Gemini CLI documents go through the adapter, then
// Unstick's shipped redactSecrets() is applied to every JSON string value.
// Output: <out>/<session_id>.jsonl (Claude/Codex line shape) + prepare_report.json
// Usage: node prepare.mjs --raw /tmp/swe/raw --out /tmp/swe/stage1
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets } from '../../packages/core/dist/src/index.js';
import { adaptGeminiSession } from './adapters/gemini-to-claude.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const rawDir = arg('--raw', '/tmp/swe/raw');
const outDir = arg('--out', '/tmp/swe/stage1');
fs.mkdirSync(outDir, { recursive: true });

const sample = JSON.parse(fs.readFileSync(path.join(here, 'sample.json'), 'utf8'));
let unstickRedactions = 0;

function redactDeep(v) {
  if (typeof v === 'string') {
    const r = redactSecrets(v);
    if (r !== v) unstickRedactions += 1; // counts JSON string values changed, not individual matches
    return r;
  }
  if (Array.isArray(v)) return v.map(redactDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = redactDeep(x);
    return o;
  }
  return v;
}

const report = { adapter: { gemini: { handled: 0, dropped: {} } }, native: { claude: 0, codex: 0 }, sessions: {} };
for (const s of sample.sessions) {
  const file = path.join(rawDir, `${s.session_id}.jsonl`);
  if (!fs.existsSync(file)) { report.sessions[s.session_id] = { status: 'missing_download' }; continue; }
  const raw = fs.readFileSync(file, 'utf8');
  let lines;
  const geminiAttempt = s.tool === 'gemini' ? adaptGeminiSession(raw) : undefined;
  const looksClaude = s.tool === 'gemini' && !geminiAttempt.ok && /"parentUuid"\s*:/.test(raw.slice(0, 200000));
  if (looksClaude) {
    report.mislabelled = report.mislabelled ?? [];
    report.mislabelled.push({ session_id: s.session_id, metadata_tool: 'gemini', actual_format: 'claude' });
    lines = raw.split(/\r?\n/);
    report.native.claude += 1;
  } else if (s.tool === 'gemini') {
    const res = geminiAttempt;
    if (!res.ok) {
      report.adapter.gemini.dropped[res.reason] = (report.adapter.gemini.dropped[res.reason] ?? 0) + 1;
      report.sessions[s.session_id] = { status: 'adapter_dropped', reason: res.reason };
      continue;
    }
    report.adapter.gemini.handled += 1;
    lines = res.lines;
  } else {
    lines = raw.split(/\r?\n/);
    report.native[s.tool] += 1;
  }
  const before = unstickRedactions;
  let malformed = 0;
  const out = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { out.push(JSON.stringify(redactDeep(JSON.parse(line)))); } catch { malformed += 1; }
  }
  fs.writeFileSync(path.join(outDir, `${s.session_id}.jsonl`), out.join('\n') + '\n');
  const format = looksClaude ? 'claude' : s.tool === 'gemini' ? 'gemini_via_adapter' : s.tool;
  report.sessions[s.session_id] = { status: 'ok', format, lines: out.length, malformedLines: malformed, unstickRedactions: unstickRedactions - before };
}
report.totalUnstickRedactions = unstickRedactions;
fs.writeFileSync(path.join(outDir, 'prepare_report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ adapter: report.adapter, native: report.native, totalUnstickRedactions: unstickRedactions }));
