// The shellcheck input of verify.yml: a boolean that defaults to false, a step that runs only when
// it is true, after checkout and before npm ci, from the repository root; its script, run as written
// there with a fake shellcheck, checks every tracked *.sh file with -S warning and fails when
// shellcheck fails or is missing. When the runner has a real shellcheck, one more case shows that
// -S warning fails on a warning and lets an info-level note pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/verify.yml'), 'utf8').replace(/\r\n/g, '\n');
const LINES = WORKFLOW.split('\n');
const indent = (line) => line.match(/^ */)[0].length;

/** The lines of the step that starts with `      - name: <name>` or `      - uses: <name>`. */
function step(name) {
  const at = LINES.findIndex((l) => l === `      - name: ${name}` || l.startsWith(`      - uses: ${name}@`));
  assert.ok(at > 0, `verify.yml has the step ${name}`);
  const out = [LINES[at]];
  for (let i = at + 1; i < LINES.length && (LINES[i].trim() === '' || indent(LINES[i]) > 6); i++) out.push(LINES[i]);
  return { at, lines: out };
}

/** The `run: |` block of a step, dedented. */
function script(lines) {
  const run = lines.findIndex((l) => /^ {8}run: \|\s*$/.test(l));
  assert.ok(run > 0, 'the step has a run block');
  const body = [];
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || indent(lines[i]) > 8); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map(indent));
  return body.map((l) => l.slice(cut)).join('\n');
}

const SHELLCHECK = step('shellcheck');
const SCRIPT = script(SHELLCHECK.lines);
const BASH = execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const REAL = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' }).status === 0;

// Records its arguments in $LOG, one per line; fails when an argument ends in bad.sh.
const FAKE = [
  '#!/usr/bin/env bash',
  'if [ "$1" = --version ]; then echo "fake shellcheck"; exit 0; fi',
  'printf \'%s\\n\' "$@" >> "$LOG"',
  'for a in "$@"; do case $a in *bad.sh) echo "$a: warning"; exit 1;; esac; done',
  '',
].join('\n');

/** Runs the step script in a throwaway repository; `tracked` are added to the index, `untracked` only written. */
function run({ tracked = {}, untracked = {}, fake = true, path } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-shellcheck-'));
  try {
    const repo = join(dir, 'repo');
    const bin = join(dir, 'bin');
    mkdirSync(repo);
    mkdirSync(bin);
    execFileSync('git', ['init', '-q'], { cwd: repo });
    for (const [name, text] of Object.entries({ ...tracked, ...untracked })) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
    if (Object.keys(tracked).length) execFileSync('git', ['add', '--', ...Object.keys(tracked)], { cwd: repo });
    if (fake) {
      writeFileSync(join(bin, 'shellcheck'), FAKE);
      chmodSync(join(bin, 'shellcheck'), 0o755);
    }
    const log = join(dir, 'args.log');
    writeFileSync(log, '');
    const r = spawnSync(BASH, ['-eo', 'pipefail', '-c', SCRIPT], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, LOG: log, PATH: path ?? (fake ? `${bin}:${process.env.PATH}` : process.env.PATH) },
    });
    return { status: r.status, out: r.stdout + r.stderr, args: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the shellcheck input is a boolean that defaults to false', () => {
  const m = WORKFLOW.match(/\n {6}shellcheck:\n((?: {8}.*\n)+)/);
  assert.ok(m, 'on.workflow_call.inputs.shellcheck exists');
  assert.match(m[1], /^ {8}type: boolean$/m);
  assert.match(m[1], /^ {8}default: false$/m);
  assert.match(m[1], /^ {8}description: .*shellcheck -S warning/m);
});

test('the step runs only when the input is true, from the root, after checkout and before npm ci', () => {
  const checkout = step('actions/checkout');
  const install = step('Install locked dependencies');
  assert.ok(checkout.at < SHELLCHECK.at && SHELLCHECK.at < install.at, 'checkout, shellcheck, npm ci');
  assert.ok(SHELLCHECK.lines.includes('        if: ${{ inputs.shellcheck }}'), 'the if condition');
  assert.ok(SHELLCHECK.lines.includes('        working-directory: .'), 'from the repository root');
  assert.equal((WORKFLOW.match(/inputs\.shellcheck/g) ?? []).length, 1, 'the input appears only in the if condition');
  assert.ok(!SHELLCHECK.lines.some((l) => /^ {8}(shell|uses|env):/.test(l)), 'job defaults give bash; nothing else is used');
});

test('it checks every tracked *.sh file, in subfolders too, with -S warning, and not untracked ones', () => {
  const r = run({ tracked: { 'a.sh': 'echo a\n', 'sub/dir/b.sh': 'echo b\n', 'c.txt': 'x\n' }, untracked: { 'untracked.sh': 'echo u\n' } });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.args, ['-S', 'warning', '--', 'a.sh', 'sub/dir/b.sh']);
  assert.match(r.out, /fake shellcheck/, 'the version is printed');
});

test('a shellcheck failure fails the step', () => {
  const r = run({ tracked: { 'good.sh': 'echo a\n', 'scripts/bad.sh': 'echo b\n' } });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /scripts\/bad\.sh: warning/);
});

test('with no tracked *.sh file it passes without calling shellcheck', () => {
  const r = run({ tracked: { 'README.md': '# x\n' }, untracked: { 'loose.sh': 'echo\n' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /No tracked \*\.sh files; skipped\./);
  assert.deepEqual(r.args, []);
});

test('without shellcheck on PATH the step fails and says why', () => {
  const r = run({ tracked: { 'a.sh': 'echo a\n' }, fake: false, path: join(tmpdir(), 'verify-shellcheck-no-such-dir') });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error title=shellcheck::shellcheck is not on this runner's PATH/);
});

test('with the real shellcheck, a warning fails and an info-level note passes', { skip: !REAL && 'no shellcheck on this machine' }, () => {
  const info = run({ tracked: { 'info.sh': '#!/bin/bash\necho $1\n' }, fake: false });
  assert.equal(info.status, 0, info.out);
  const warning = run({ tracked: { 'warn.sh': '#!/bin/bash\nunused=1\n' }, fake: false });
  assert.notEqual(warning.status, 0, warning.out);
  assert.match(warning.out, /SC2034/);
});
