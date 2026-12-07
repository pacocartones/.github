// The script inside .github/workflows/ai-trailer-alert.yml, run as written there. A fake `gh` on
// PATH answers each read of the commit from a list the case gives, one answer per call (the last
// one repeats): a JSON commit, which it filters with the script's own --jq through jq as the real
// gh does, or a failure. Every call is recorded. No network, and the pause between reads is the
// PAUSE variable, set to 0 here (5 in the workflow).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(ROOT, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
const WORKFLOW = read('ai-trailer-alert.yml');
const CALLER = read('ai-trailer-alert-caller.yml');

/** The `run: |` block of the step with `id: <id>`, dedented. */
function stepScript(text, id) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s+id: ${id}\\s*$`).test(l));
  assert.ok(at > 0, `ai-trailer-alert.yml has a step with id: ${id}`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const body = [];
  const base = lines[run].match(/^ */)[0].length;
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

const SCRIPT = stepScript(WORKFLOW, 'check');

// Answer n (or the last one): <n>.code is the exit code, <n>.json the commit; with code 0 the JSON
// goes through jq with the --jq filter of the call, as gh does.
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
const SHA = '0123456789abcdef0123456789abcdef01234567';
const CANARY = 'Message canary QWV-MESSAGE';
const CLEAN = `fix: something (#12)\n\n${CANARY}\n`;

/** A read that answers with this commit message. */
const commit = (message) => ({ code: 0, json: { sha: SHA, commit: { message } } });
/** A read that fails. */
const broken = { code: 1 };

function run({ reads = [commit(CLEAN)], sha = SHA } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-trailer-alert-'));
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
      SHA: sha,
      PAUSE: '0',
    };
    const res = spawnSync('bash', ['-e', script], { cwd: dir, encoding: 'utf8', env });
    const calls = readdirSync(join(dir, 'calls')).map(Number).sort((a, b) => a - b)
      .map((n) => readFileSync(join(dir, 'calls', String(n)), 'utf8').replace(/\n$/, '').split('\n'));
    const out = res.stdout + res.stderr;
    for (const canary of ['QWV-MESSAGE', 'QWV-GH-OUTPUT', 'claude.ai/code']) {
      assert.ok(!out.includes(canary), `the log holds ${JSON.stringify(canary)}:\n${out}`);
    }
    const errors = out.split('\n').filter((l) => l.startsWith('::error'));
    return { code: res.status, out, calls, errors };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = (r) => {
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.errors, [], r.out);
  assert.match(r.out, /no AI attribution in 0123456\n/);
  return r;
};
const fails = (r, pattern) => {
  assert.equal(r.code, 1, r.out);
  assert.equal(r.errors.length, 1, r.out);
  assert.match(r.errors[0], pattern, r.out);
  assert.doesNotMatch(r.out, /no AI attribution/);
  return r;
};

test('a clean message passes on the first read, through the API', () => {
  const r = passes(run());
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0], ['api', `repos/${REPO}/commits/${SHA}`, '--jq', '.commit.message']);
});

test('an AI co-author trailer fails, names the short SHA and says nothing was changed', () => {
  const r = fails(run({ reads: [commit(`${CLEAN}\nCo-authored-by: Claude <noreply@anthropic.com>\n`)] }), /AI attribution on the default branch::0123456 landed/);
  assert.match(r.errors[0], /Nothing was changed/);
  assert.equal(r.calls.length, 1);
});

test('the forms it catches, the forms of the old copies included, and the ones it leaves', () => {
  for (const f of [
    // The forms the copies in the callers caught before.
    'Co-authored-by: Claude <noreply@anthropic.com>', 'co-authored-by: GPT-5', 'Co-authored-by: ChatGPT', 'Co-authored-by: Copilot <x@users.noreply.github.com>',
    'Co-authored-by: codebuff', 'Co-authored-by: Gemini', 'Co-authored-by: Cursor Agent', 'Co-authored-by: aider', 'Co-authored-by: Devin',
    'Co-authored-by: Anthropic', 'Co-authored-by: OpenAI', 'Co-authored-by: agent:fleet', 'Generated with Claude', 'generated by chatgpt',
    'Generated with Copilot', 'generated by codex', 'Generated with Gemini', 'Generated by an AI', 'generated with a ai', '🤖',
    // The forms of the shared pattern that the copies missed.
    'Generated with [Claude Code](https://claude.ai/code)', 'Generated with **Claude Code**', 'Generated with _[Claude Code](https://claude.com/claude-code)_',
    'Generated by: Claude', 'Co-authored-by: OpenAI Codex', 'Co-authored-by: codex', 'Generated with Cursor', 'CO-AUTHORED-BY:\tCLAUDE',
    // A digit after the tool name is still a boundary.
    'Generated by ChatGPT4', 'Generated with Claude3.5',
  ]) fails(run({ reads: [commit(`${CLEAN}\n${f}\n`)] }), /AI attribution/);
  for (const f of [
    'Co-authored-by: Jane Doe <jane@example.com>', 'Generated with make', 'The docs were generated by hand.',
    'This adds a check for Claude footers.', 'generated with care', 'Generated by the release script',
    // The tool name of the generated-by group is a whole word, not a prefix of a longer one.
    'generated by: cursory review', 'Generated by: a airflow DAG', 'Generated with Claudette', 'Generated by Copilots2',
  ]) passes(run({ reads: [commit(`${CLEAN}\n${f}\n`)] }));
  fails(run({ reads: [commit(`${CLEAN}\nCo-authored-by: agent:bot\n`)] }), /AI attribution/);
});

test('a failed read, then a good one, decides on the good one', () => {
  passes(run({ reads: [broken, commit(CLEAN)] }));
  fails(run({ reads: [broken, broken, commit(`${CLEAN}\n🤖\n`)] }), /AI attribution/);
});

test('every read fails: the run fails after 3 tries, it never passes unread', () => {
  const r = fails(run({ reads: [broken] }), /could not be read \(3 tries\)/);
  assert.equal(r.calls.length, 3);
});

test('without a full commit SHA it fails before any read', () => {
  for (const sha of ['', 'main', SHA.slice(0, 7), `${SHA}0`, SHA.toUpperCase()]) {
    const r = fails(run({ sha }), /no commit SHA/);
    assert.equal(r.calls.length, 0);
  }
});

// The workflow around the script.

test('the pattern is commit-policy.yml\'s ai_pattern, byte for byte', () => {
  const value = (text, name) => {
    const m = [...text.matchAll(new RegExp(`^\\s*${name}='([^']*)'\\s*$`, 'gm'))];
    assert.equal(m.length, 1, `exactly one ${name}= line`);
    return m[0][1];
  };
  assert.equal(value(WORKFLOW, 'ai_pattern'), value(read('commit-policy.yml'), 'ai_pattern'));
  assert.match(SCRIPT, /grep -Eiq -- "\$ai_pattern" "\$tmp\/message"/);
});

test('the pause defaults to 5 seconds and the workflow does not set it', () => {
  assert.match(SCRIPT, /pause=\$\{PAUSE:-5\}/);
  assert.doesNotMatch(WORKFLOW, /^\s+PAUSE:/m);
});

test('only ids go through env; the message is never read from the event', () => {
  const env = WORKFLOW.match(/\n {8}env:\n((?: {10}.*\n)+)/)[1].split('\n').filter(Boolean).map((l) => l.trim());
  assert.deepEqual(env, ['GH_TOKEN: ${{ github.token }}', 'REPO: ${{ github.repository }}', 'SHA: ${{ github.sha }}']);
  assert.doesNotMatch(SCRIPT, /\$\{\{/, 'no expression in the script');
  assert.doesNotMatch(SCRIPT, /GITHUB_EVENT_PATH|git log/, 'neither the event file nor a checkout');
});

test('no checkout, the job name, the input and the narrowest permissions', () => {
  assert.doesNotMatch(WORKFLOW, /actions\/checkout|\buses:/);
  assert.match(WORKFLOW, /^name: AI trailer alert\n/);
  assert.match(WORKFLOW, /\non:\n {2}workflow_call:\n {4}inputs:\n {6}runner:\n/);
  assert.match(WORKFLOW, /\npermissions: \{\}\n/);
  assert.match(WORKFLOW, /\n {2}alert:\n {4}name: AI trailer alert\n/);
  assert.match(WORKFLOW, /\n {4}timeout-minutes: 5\n/);
  assert.match(WORKFLOW, /\n {4}permissions:\n {6}contents: read\n {4}steps:\n/);
});

test('the caller: push to main only, contents: read, by local path', () => {
  assert.match(CALLER, /\non:\n {2}push:\n {4}branches: \[main\]\n\npermissions: \{\}\n/);
  assert.match(CALLER, /\n {2}alert:\n {4}permissions:\n {6}contents: read\n {4}uses: \.\/\.github\/workflows\/ai-trailer-alert\.yml\n$/);
});
