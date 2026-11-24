import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';

const cliEntry = path.resolve('dist/src/index.js');

describe('unstick CLI', () => {
  it('runs check on a healthy fixture and reports OK', () => {
    const out = execFileSync(
      process.execPath,
      [cliEntry, 'check', '../../eval/fixtures11/04_healthy_readonly_25_reads.jsonl'],
      { encoding: 'utf8' }
    );
    assert.ok(out.includes('OK'));
  });

  it('runs check on a stuck pager fixture and outputs diff preview without modifying files', () => {
    const out = execFileSync(
      process.execPath,
      [cliEntry, 'check', '../../eval/fixtures11/08_stuck_git_log_end.jsonl'],
      { encoding: 'utf8' }
    );
    assert.ok(out.includes('waiting_for_input'));
    assert.ok(out.includes('Diff Preview'));
    assert.ok(out.includes('No files modified.'));
  });

  it('runs replay on the 11 fixtures and separates Real vs Synthetic metrics', () => {
    const out = execFileSync(
      process.execPath,
      [cliEntry, 'replay', '../../eval/fixtures11/labels.json'],
      { encoding: 'utf8' }
    );
    assert.ok(out.includes('Real     : 0 sessions'));
    assert.ok(out.includes('Synthetic: 11 sessions'));
    assert.ok(out.includes('FP=0.0% (0/7)'));
  });
});
