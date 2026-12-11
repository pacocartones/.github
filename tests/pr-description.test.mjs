// The script inside .github/workflows/pr-description.yml, run as written there. A fake `gh` on
// PATH answers each read of the pull request from a list the case gives, one answer per call (the
// last one repeats): a JSON pull request, which it filters with the script's own --jq through jq
// as the real gh does, or a failure. Every call is recorded. No network, and the pause between
// reads is the PAUSE variable, set to 0 here (10 in the workflow).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/pr-description.yml'), 'utf8').replace(/\r\n/g, '\n');
const CALLER = readFileSync(join(ROOT, '.github/workflows/pr-description-caller.yml'), 'utf8').replace(/\r\n/g, '\n');

/** The `run: |` block of the step with `id: <id>`, dedented. */
function stepScript(text, id) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s+id: ${id}\\s*$`).test(l));
  assert.ok(at > 0, `pr-description.yml has a step with id: ${id}`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const body = [];
  const base = lines[run].match(/^ */)[0].length;
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

const SCRIPT = stepScript(WORKFLOW, 'check');

// Answer n (or the last one): <n>.code is the exit code, <n>.json the pull request; with code 0
// the JSON goes through jq with the --jq filter of the call, as gh does.
const FAKE_GH = [
  '#!/bin/sh',
  'd=$FAKE_DIR',
  'n=$(( $(ls "$d/calls" | wc -l) + 1 ))',
  'printf \'%s\\n\' "$@" > "$d/calls/$n"',
  'filter=. prev=',
  'for a in "$@"; do',
  '  if [ "$prev" = --jq ]; then filter=$a; fi',
  '  prev=$a',
  'done',
  'a=$n',
  'while [ ! -e "$d/answers/$a.code" ]; do a=$((a - 1)); done',
  'code=$(cat "$d/answers/$a.code")',
  'if [ "$code" != 0 ]; then echo "gh: Server Error QWV-GH-OUTPUT (HTTP 502)" >&2; exit "$code"; fi',
  'jq -r "$filter" "$d/answers/$a.json"',
  '',
].join('\n');

const REPO = 'pacocartones/repo';
const PR = '12';
const MAINTAINER = { login: 'pacocartones', id: 253313177 };
const BODY_CANARY = 'Body canary QWV-BODY';
const FOOTER = 'Generated with [Claude Code](https://claude.ai/code)';
const CLEAN = `${BODY_CANARY}\n\nWhat changed and why.\n`;
const WITH_FOOTER = `${CLEAN}\n${FOOTER}\n`;

/** A read that answers with this body (a string, or null). */
const body = (b) => ({ code: 0, json: { number: Number(PR), title: 'QWV-TITLE', body: b } });
/** A read that fails. */
const broken = { code: 1 };

/**
 * Run the check.
 *   author: { login, id } of the pull request's author. reads: the answers, in order.
 *   inputs: maintainer-login, maintainer-id, extra-logins (the workflow defaults if left out).
 */
function run({ author = MAINTAINER, reads = [body(CLEAN)], login = 'pacocartones', id = '253313177', extra = '', number = PR } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-description-'));
  try {
    for (const sub of ['bin', 'calls', 'answers', 'tmp']) mkdirSync(join(dir, sub));
    reads.forEach((r, i) => {
      writeFileSync(join(dir, 'answers', `${i + 1}.code`), String(r.code));
      if (r.json) writeFileSync(join(dir, 'answers', `${i + 1}.json`), JSON.stringify(r.json));
    });
    writeFileSync(join(dir, 'bin', 'gh'), FAKE_GH);
    chmodSync(join(dir, 'bin', 'gh'), 0o755);
    const script = join(dir, 'check.sh');
    writeFileSync(script, SCRIPT);
    const env = {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      FAKE_DIR: dir,
      RUNNER_TEMP: join(dir, 'tmp'),
      GH_TOKEN: 'dummy',
      REPO,
      PR: number,
      AUTHOR_LOGIN: author.login,
      AUTHOR_ID: String(author.id),
      MAINTAINER_LOGIN: login,
      MAINTAINER_ID: id,
      EXTRA_LOGINS: extra,
      PAUSE: '0',
    };
    const res = spawnSync('bash', ['-e', script], { cwd: dir, encoding: 'utf8', env });
    const calls = readdirSync(join(dir, 'calls')).map(Number).sort((a, b) => a - b)
      .map((n) => readFileSync(join(dir, 'calls', String(n)), 'utf8').replace(/\n$/, '').split('\n'));
    const out = res.stdout + res.stderr;
    for (const canary of ['QWV-BODY', 'QWV-TITLE', 'QWV-GH-OUTPUT', 'claude.ai/code']) {
      assert.ok(!out.includes(canary), `the log holds ${JSON.stringify(canary)}:\n${out}`);
    }
    const errors = out.split('\n').filter((l) => l.startsWith('::error'));
    return { code: res.status, out, calls, errors };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = (r, pattern = /pull request description: ok/) => {
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.errors, [], r.out);
  assert.match(r.out, pattern);
  return r;
};
const fails = (r, pattern) => {
  assert.equal(r.code, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(r.errors[0], pattern, r.out);
  assert.doesNotMatch(r.out, /description: ok/);
  return r;
};

// Who is checked.

test('not a maintainer: passes at once, nothing is read', () => {
  const r = passes(run({ author: { login: 'someone', id: 42 }, reads: [body(WITH_FOOTER)] }), /not a maintainer pull request: not checked/);
  assert.equal(r.calls.length, 0);
});

test('the maintainer by login in a different case: checked', () => {
  const r = fails(run({ author: { login: 'PacoCartones', id: 1 }, reads: [body(WITH_FOOTER)] }), /AI footer/);
  assert.equal(r.calls.length, 4);
});

test('the maintainer by id with a renamed login: checked', () => {
  const r = fails(run({ author: { login: 'renamed-paco', id: 253313177 }, reads: [body(WITH_FOOTER)] }), /AI footer/);
  assert.equal(r.calls.length, 4);
});

test('a login in extra-logins, in any case: checked; one not in it is not', () => {
  fails(run({ author: { login: 'leonmag', id: 7 }, extra: 'someone-else LeonMAG', reads: [body(WITH_FOOTER)] }), /AI footer/);
  passes(run({ author: { login: 'leonmag', id: 7 }, extra: '', reads: [body(WITH_FOOTER)] }), /not a maintainer/);
});

test('with no caller input, the second maintainer\'s pull request is checked; an empty extra-logins turns that off', () => {
  const extra = WORKFLOW.match(/\n {6}extra-logins:\n(?: {8}.*\n)*? {8}default: (.*)\n/)[1];
  assert.equal(extra, 'LeonMAG');
  for (const login of ['LeonMAG', 'leonmag']) {
    fails(run({ author: { login, id: 261010486 }, extra, reads: [body(WITH_FOOTER)] }), /AI footer/);
    passes(run({ author: { login, id: 261010486 }, extra, reads: [body(CLEAN)] }));
  }
  passes(run({ author: { login: 'leonmag2', id: 7 }, extra, reads: [body(WITH_FOOTER)] }), /not a maintainer/);
  passes(run({ author: { login: 'LeonMAG', id: 261010486 }, extra: '', reads: [body(WITH_FOOTER)] }), /not a maintainer/);
});

test('an empty maintainer-id leaves only the logins', () => {
  passes(run({ author: { login: 'renamed-paco', id: 253313177 }, id: '', reads: [body(WITH_FOOTER)] }), /not a maintainer/);
});

// What is read.

test('a clean description passes on the first read, through the API', () => {
  const r = passes(run());
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0], ['api', `repos/${REPO}/pulls/${PR}`, '--jq', '.body // ""']);
});

test('a footer that is gone on the third read passes', () => {
  const r = passes(run({ reads: [body(WITH_FOOTER), body(WITH_FOOTER), body(CLEAN)] }));
  assert.equal(r.calls.length, 3);
});

test('a footer on all 4 reads fails, says to remove it and that an edit reruns the check', () => {
  const r = fails(run({ reads: [body(WITH_FOOTER)] }), /remove it/);
  assert.match(r.errors[0], /[Ee]diting the description reruns this check/);
  assert.equal(r.calls.length, 4, 'at most 4 reads');
});

test('every read fails: the check fails, it never passes unread', () => {
  const r = fails(run({ reads: [broken] }), /could not be read/);
  assert.equal(r.calls.length, 4);
});

test('a failed read, then a clean one, passes', () => {
  passes(run({ reads: [broken, body(CLEAN)] }));
});

test('a null description counts as empty and passes', () => {
  passes(run({ reads: [body(null)] }));
  passes(run({ reads: [body('')] }));
});

test('the footer pattern: the forms it catches and the ones it leaves', () => {
  for (const f of [
    FOOTER, '🤖 generated by claude', 'GENERATED WITH CHATGPT', 'Generated by an AI', 'generated with a ai',
    'Co-Authored-By: Claude <noreply@anthropic.com>', 'co-authored-by:   copilot', 'Co-authored-by:\tagent:fleet',
    'Co-authored-by: OpenAI Codex', 'Generated with **Claude Code**',
    'Generated with _[Claude Code](https://claude.com/claude-code)_', 'Generated by: Claude',
  ]) fails(run({ reads: [body(`${CLEAN}\n${f}\n`)] }), /AI footer/);
  for (const f of [
    'Co-authored-by: Jane Doe <jane@example.com>', 'Generated with make', 'The docs were generated by hand.',
    'This adds a check for Claude footers.', 'generated with care', 'Generated by the release script',
    'This PR was not generated with any tool',
    // The tool name of the generated-by group is a whole word, not a prefix of a longer one.
    'generated by: cursory review', 'Generated by: a airflow DAG', 'Generated with Claudette', 'Generated by Copilots2',
  ]) passes(run({ reads: [body(`${CLEAN}\n${f}\n`)] }));
  // The boundary is any character that is not a letter, or the end of the line, so a digit after
  // the tool name still counts as a footer.
  for (const f of ['Generated by Claude.', 'Generated with ChatGPT-5', 'Generated by: Cursor (agent)', 'generated with codex\tcli', 'Generated with an AI, then edited',
    'Generated by ChatGPT4', 'Generated with Claude3.5']) {
    fails(run({ reads: [body(`${CLEAN}\n${f}\n`)] }), /AI footer/);
  }
  // No boundary after the co-authored-by group: agent: ends in a colon.
  fails(run({ reads: [body(`${CLEAN}\nCo-authored-by: agent:bot\n`)] }), /AI footer/);
});

test('outside a pull request it passes at once', () => {
  const r = passes(run({ number: '' }), /not a pull request/);
  assert.equal(r.calls.length, 0);
});

// The workflow around the script.

test('the footer pattern is the agreed one, byte for byte', () => {
  const pattern = 'generated (with|by):?[[:space:]]+[_*[]*(claude|chatgpt|copilot|codex|gemini|cursor|an? ai)([^a-z]|$)|co-authored-by:[[:space:]]*(claude|gpt|chatgpt|copilot|codebuff|gemini|cursor|aider|devin|codex|anthropic|openai|agent:)';
  assert.ok(SCRIPT.includes(`footer='${pattern}'`));
  assert.match(SCRIPT, /grep -Eiq -- "\$footer"/);
});

test('the pause defaults to 10 seconds and the workflow does not set it', () => {
  assert.match(SCRIPT, /pause=\$\{PAUSE:-10\}/);
  assert.doesNotMatch(WORKFLOW, /^\s+PAUSE:/m);
});

test('event values go through env; the body is never read from the event', () => {
  const env = WORKFLOW.match(/\n {8}env:\n((?: {10}.*\n)+)/)[1].split('\n').filter(Boolean).map((l) => l.trim().split(':')[0]);
  assert.deepEqual(env, ['GH_TOKEN', 'REPO', 'PR', 'AUTHOR_LOGIN', 'AUTHOR_ID', 'MAINTAINER_LOGIN', 'MAINTAINER_ID', 'EXTRA_LOGINS']);
  assert.doesNotMatch(SCRIPT, /\$\{\{/, 'no expression in the script');
  assert.doesNotMatch(SCRIPT, /GITHUB_EVENT_PATH/, 'not from the event file');
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*\.body\b[^}]*\}\}/);
});

test('no checkout, the job name, the inputs and the narrowest permissions', () => {
  assert.doesNotMatch(WORKFLOW, /actions\/checkout|\buses:/);
  assert.match(WORKFLOW, /\non:\n {2}workflow_call:\n/);
  assert.match(WORKFLOW, /^name: PR description\n/);
  assert.match(WORKFLOW, /\n {2}check:\n {4}name: PR description\n/);
  assert.match(WORKFLOW, /\n {4}timeout-minutes: 5\n/);
  assert.match(WORKFLOW, /\n {4}permissions:\n {6}pull-requests: read\n {4}steps:\n/);
  assert.match(WORKFLOW, /\npermissions: \{\}\n/);
  assert.match(WORKFLOW, /\n {6}maintainer-login:\n(?: {8}.*\n)* {8}default: pacocartones\n/);
  assert.match(WORKFLOW, /\n {6}maintainer-id:\n(?: {8}.*\n)* {8}default: '253313177'\n/);
  assert.match(WORKFLOW, /\n {6}extra-logins:\n(?: {8}.*\n)* {8}default: LeonMAG\n/);
});

test('the caller: the trigger types, its permission, and no input (the second maintainer is the default)', () => {
  assert.match(CALLER, /\n {4}types: \[opened, edited, synchronize, reopened\]\n/);
  assert.match(CALLER, /\npermissions: \{\}\n/);
  assert.match(CALLER, /\n {2}pr-description:\n {4}permissions:\n {6}pull-requests: read\n {4}uses: \.\/\.github\/workflows\/pr-description\.yml\n/);
  assert.doesNotMatch(CALLER, /^ {4}with:/m);
  assert.doesNotMatch(CALLER, /LeonMAG/i);
});
