// not-blocked.yml: its run script fails with the blocked label and passes without it; it checks
// out nothing, holds no token and reads the label only through env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEXT = readFileSync(join(ROOT, '.github/workflows/not-blocked.yml'), 'utf8').replace(/\r\n/g, '\n');
const CALLER = readFileSync(join(ROOT, '.github/workflows/not-blocked-caller.yml'), 'utf8').replace(/\r\n/g, '\n');

function script(text) {
  const lines = text.split('\n');
  const run = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  assert.ok(run > 0, 'not-blocked.yml has a run block');
  const base = lines[run].match(/^ */)[0].length;
  const body = [];
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

const run = (blocked) => spawnSync('bash', ['-c', script(TEXT)], { encoding: 'utf8', env: { ...process.env, BLOCKED: blocked } });

test('the blocked label fails the check, with the reason', () => {
  const r = run('true');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error title=Blocked::/);
});

test('without the label the check passes', () => {
  const r = run('false');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /not blocked/);
});

test('it reads the label names through env, checks out nothing and holds no permission', () => {
  assert.match(TEXT, /BLOCKED: \$\{\{ contains\(github\.event\.pull_request\.labels\.\*\.name, 'blocked'\) \}\}/);
  assert.doesNotMatch(TEXT, /actions\/checkout/);
  assert.match(TEXT, /^ {4}permissions: \{\}$/m);
});

test('the caller listens to label changes, so removing the label reruns the check', () => {
  assert.match(CALLER, /types: \[opened, synchronize, reopened, labeled, unlabeled\]/);
});
