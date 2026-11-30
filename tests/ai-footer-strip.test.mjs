// The script inside .github/workflows/ai-footer-strip.yml, run as written there. A fake `gh`
// on PATH records every API call instead of sending it and answers a GET with the current body
// the case gives it, so each case shows what the workflow would read and PATCH (or that it would
// not call the API at all).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOW = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/ai-footer-strip.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

/** The `run: |` block of the step with `id: strip`, dedented. */
function stripScript(text) {
  const lines = text.split('\n');
  const id = lines.findIndex((l) => /^\s+id: strip\s*$/.test(l));
  assert.ok(id > 0, 'ai-footer-strip.yml has a step with id: strip');
  const run = lines.findIndex((l, i) => i > id && /^\s+run: \|\s*$/.test(l));
  const body = [];
  const base = lines[run].match(/^ */)[0].length;
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

const SCRIPT = stripScript(WORKFLOW);

// The fake gh writes the arguments of each call to calls/<n>, and the JSON payload of a write
// (--input) to a file. A call without --input is a read: it prints current.json, or fails like
// gh does when the file get-fails exists.
const FAKE_GH = [
  '#!/bin/sh',
  'n=$(ls "$FAKE_DIR/calls" | wc -l)',
  'printf \'%s\\n\' "$@" > "$FAKE_DIR/calls/$((n + 1))"',
  'write=0',
  'while [ $# -gt 0 ]; do',
  '  if [ "$1" = --input ]; then write=1; if [ "$2" = - ]; then cat; else cat "$2"; fi > "$FAKE_DIR/stdin"; fi',
  '  shift',
  'done',
  'if [ "$write" = 0 ]; then',
  '  if [ -e "$FAKE_DIR/get-fails" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi',
  '  cat "$FAKE_DIR/current.json"',
  'fi',
  '',
].join('\n');

/**
 * Run the script for one event. `body` is the text of the issue, comment or review in the event;
 * `current` is the body a GET returns (by default the same text; null for a JSON null), and
 * `getFails` makes the GET fail. Returns { code, out, calls, args, payload, summary }: calls holds
 * the arguments of every gh call; args and payload are those of the write, null when nothing was written.
 */
function run({ event = 'issue_comment', body, current = body, getFails = false, authorId = '253313177' }) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-footer-'));
  try {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    mkdirSync(join(dir, 'calls'));
    writeFileSync(join(dir, 'current.json'), JSON.stringify({ id: 1, body: current, user: { id: 253313177 } }, null, 2) + '\n');
    if (getFails) writeFileSync(join(dir, 'get-fails'), '');
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    const script = join(dir, 'strip.sh');
    writeFileSync(script, SCRIPT);
    const runnerTemp = join(dir, 'tmp');
    mkdirSync(runnerTemp);
    const summary = join(dir, 'summary.md');
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_DIR: dir,
      RUNNER_TEMP: runnerTemp,
      GITHUB_STEP_SUMMARY: summary,
      GH_TOKEN: 'dummy',
      REPO: 'pacocartones/repo',
      EVENT: event,
      AUTHOR_ID: authorId,
      ISSUE_BODY: '', COMMENT_BODY: '', REVIEW_BODY: '', PR_BODY: '',
      ISSUE: '7', PR: '', COMMENT_ID: '', REVIEW_ID: '', URL: '',
    };
    if (event === 'issues') Object.assign(env, { ISSUE_BODY: body, URL: 'https://github.com/pacocartones/repo/issues/7' });
    if (event === 'pull_request') Object.assign(env, { ISSUE: '', PR: '8', PR_BODY: body, URL: 'https://github.com/pacocartones/repo/pull/8' });
    if (event === 'issue_comment') Object.assign(env, { ISSUE_BODY: 'the issue itself', COMMENT_BODY: body, COMMENT_ID: '101', URL: 'https://github.com/pacocartones/repo/issues/7#issuecomment-101' });
    if (event === 'pull_request_review_comment') Object.assign(env, { ISSUE: '', PR: '8', COMMENT_BODY: body, COMMENT_ID: '202', URL: 'https://github.com/pacocartones/repo/pull/8#discussion_r202' });
    if (event === 'pull_request_review') Object.assign(env, { ISSUE: '', PR: '8', REVIEW_BODY: body, REVIEW_ID: '303', URL: 'https://github.com/pacocartones/repo/pull/8#pullrequestreview-303' });
    const res = spawnSync('bash', ['-e', script], { cwd: dir, encoding: 'utf8', env });
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
    const stdin = read('stdin');
    const calls = readdirSync(join(dir, 'calls')).map(Number).sort((a, b) => a - b)
      .map((n) => read(`calls/${n}`).replace(/\n$/, '').split('\n'));
    return {
      code: res.status,
      out: res.stdout + res.stderr,
      calls,
      args: calls.find((c) => c.includes('--input')) ?? null,
      payload: stdin === null ? null : JSON.parse(stdin),
      summary: read('summary.md'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The body the workflow would write back, or null when it would leave the text alone. */
const cleaned = (body, opts = {}) => {
  const r = run({ body, ...opts });
  assert.equal(r.code, 0, r.out);
  return r.payload === null ? null : r.payload.body;
};

const FOOTERS = [
  'Generated by [Claude Code](https://claude.ai/code)',
  '_Generated by [Claude Code](https://claude.ai/code)_',
  '*Generated by [Claude Code](https://claude.ai/code)*',
  '**Generated with [Claude Code](https://claude.com/claude-code)**',
  '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
  '_🤖 Generated with [Claude Code](https://claude.ai/code)_',
  '🤖 _Generated with [Claude Code](https://claude.ai/code)_',
  'Generated with Claude Code',
  'Generated by Claude Code.',
  '_Generated by Claude Code._',
  '_Generated by [Claude Code](https://claude.ai/code)_.',
  '  Generated with [Claude Code](https://claude.ai/code)  ',
  'generated with claude code',
];

test('every real footer variant is removed', () => {
  for (const footer of FOOTERS) {
    assert.equal(cleaned(`Done: the tests pass.\n\n${footer}`), 'Done: the tests pass.', footer);
    assert.equal(cleaned(`Done: the tests pass.\n\n${footer}\n`), 'Done: the tests pass.', `${footer} + newline`);
    assert.equal(cleaned(`Done.\r\n\r\n${footer}\r\n`), 'Done.', `${footer} with CRLF`);
  }
});

test('the usual separator goes with the footer', () => {
  assert.equal(cleaned('Done.\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_'), 'Done.');
});

const FOOTER = '_Generated by [Claude Code](https://claude.ai/code)_';

test('a --- line before a final footer is removed', () => {
  assert.equal(cleaned(`Done.\n\n---\n${FOOTER}\n`), 'Done.', 'LF');
  assert.equal(cleaned(`Done.\r\n\r\n---\r\n${FOOTER}\r\n`), 'Done.', 'CRLF');
  assert.equal(cleaned(`Done.\n\n---\n\n \t\n\n${FOOTER}`), 'Done.', 'blank lines between');
  assert.equal(cleaned(`Done.\n  \n   --- \t\n${FOOTER}`), 'Done.', 'indented, trailing spaces, whitespace-only blank above');
  assert.equal(cleaned(`---\n${FOOTER}`), '', 'first line of the body');
  assert.equal(cleaned(`---\r\n\r\n${FOOTER}\r\n`), '', 'first line of the body, CRLF');
});

test('a --- line that is not the footer separator is kept', () => {
  assert.equal(cleaned(`Title\n---\n${FOOTER}`), 'Title\n---', 'text on the line above (heading underline)');
  assert.equal(cleaned(`Title\r\n---\r\n\r\n${FOOTER}\r\n`), 'Title\r\n---', 'heading underline, CRLF');
  assert.equal(cleaned(`Done.\n\n---\nNote.\n\n${FOOTER}`), 'Done.\n\n---\nNote.', 'text between it and the footer');
  assert.equal(cleaned(`Intro.\n\n---\n\nBody.\n\nMore.\n\n${FOOTER}`), 'Intro.\n\n---\n\nBody.\n\nMore.', 'far from the footer');
  assert.equal(cleaned(`Done.\n\n---\n${FOOTER}\nPS.`), 'Done.\n\n---\nPS.', 'text after the footer');
  assert.equal(cleaned(`Done.\n\n---\n\n---\n${FOOTER}`), 'Done.\n\n---', 'two --- lines: only the last goes');
  for (const rule of ['----', '- - -', '***', '___', '    ---', '--- x', '--']) {
    assert.equal(cleaned(`Done.\n\n${rule}\n${FOOTER}`), `Done.\n\n${rule}`, JSON.stringify(rule));
  }
});

test('a --- line goes only when a footer goes', () => {
  const r = run({ body: 'Done.\n\n---\n' });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.args, null, 'no API call');
});

test('a footer in the middle is removed and the lines around it are kept', () => {
  assert.equal(cleaned('First.\nGenerated with Claude Code\nLast.'), 'First.\nLast.');
});

test('a sentence that only mentions Claude Code is kept', () => {
  for (const body of [
    'I used Claude Code for this change.',
    'This summary was generated by Claude Code and checked by hand.',
    'Generated by Claude Code, then edited.',
    'Generated by Claude Code and reviewed',
    'Not generated with Claude Code',
    '> Generated with Claude Code',
    '- Generated with Claude Code',
    'Generated by [Claude Code](https://claude.ai/code) for issue 4',
    'Generated with Claude',
    'Generated by Copilot',
  ]) {
    assert.equal(cleaned(`Note.\n\n${body}`), null, body);
  }
});

test('a Co-Authored-By line is kept', () => {
  for (const body of ['Co-Authored-By: Claude <noreply@anthropic.com>', 'Co-authored-by: Claude Opus <noreply@anthropic.com>']) {
    assert.equal(cleaned(`Commit text.\n\n${body}`), null, body);
    assert.equal(cleaned(`Commit text.\n\n${body}\n\nGenerated with Claude Code`), `Commit text.\n\n${body}`, `${body} + footer`);
  }
});

test('the rest of the body is unchanged byte for byte apart from trailing blank lines', () => {
  const rest = [
    '## Résumé ✅\t',
    '',
    'Line with two trailing spaces  ',
    '\tTabbed line\r',
    '```bash',
    'echo "$HOME" `date` \\n %s',
    '```',
    '',
    '',
    '',
    '| a | b |',
    '* not *emphasis* Generated with Claude Code here',
    '---',
  ].join('\n');
  assert.equal(cleaned(`${rest}\n_Generated by [Claude Code](https://claude.ai/code)_\n\n  \n`), rest);
  assert.equal(cleaned(`${rest}\n\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`), rest);
});

test('a body without a footer is not touched', () => {
  const r = run({ body: 'Plain text.\n\n\n' });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.args, null, 'no API call');
  assert.match(r.out, /no AI footer/);
  assert.equal(run({ body: '' }).args, null, 'an empty body needs no call');
});

test('only the maintainer account is edited', () => {
  for (const authorId of ['12345678', '1253313177', '2533131770', '']) {
    const r = run({ body: 'Hi.\n\nGenerated with Claude Code', authorId });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.args, null, `author id ${JSON.stringify(authorId)}`);
  }
  assert.notEqual(run({ body: 'Hi.\n\nGenerated with Claude Code' }).args, null, 'the maintainer id is edited');
});

test('each event is written back to its own endpoint, with a notice and a summary line', () => {
  const cases = {
    issues: ['repos/pacocartones/repo/issues/7', '7', 'https://github.com/pacocartones/repo/issues/7'],
    pull_request: ['repos/pacocartones/repo/pulls/8', '8', 'https://github.com/pacocartones/repo/pull/8'],
    issue_comment: ['repos/pacocartones/repo/issues/comments/101', '101', 'https://github.com/pacocartones/repo/issues/7#issuecomment-101'],
    pull_request_review_comment: ['repos/pacocartones/repo/pulls/comments/202', '202', 'https://github.com/pacocartones/repo/pull/8#discussion_r202'],
    pull_request_review: ['repos/pacocartones/repo/pulls/8/reviews/303', '303', 'https://github.com/pacocartones/repo/pull/8#pullrequestreview-303'],
  };
  for (const [event, [endpoint, id, url]] of Object.entries(cases)) {
    const r = run({ event, body: `Text of ${event}.\n\n_Generated by [Claude Code](https://claude.ai/code)_` });
    assert.equal(r.code, 0, r.out);
    // GitHub updates a review with PUT; issues and comments with PATCH.
    const method = r.args.indexOf('-X');
    assert.equal(r.args[method + 1], event === 'pull_request_review' ? 'PUT' : 'PATCH', `${event}: ${r.args}`);
    assert.ok(r.args.includes(endpoint), `${event}: ${r.args}`);
    assert.deepEqual(r.payload, { body: `Text of ${event}.` }, event);
    assert.match(r.out, new RegExp(`::notice::.*${event}.*${id}.*${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), event);
    assert.ok(r.summary.includes(event) && r.summary.includes(id) && r.summary.includes(url), `${event} summary: ${r.summary}`);
  }
});

test('the event body is read from its own variable, not from another event field', () => {
  // On issue_comment the issue body is also set; only the comment is edited.
  const r = run({ event: 'issue_comment', body: 'No footer here.' });
  assert.equal(r.args, null, r.out);
});

test('a pull request description is covered: the job runs on pull_request opened and edited by the maintainer', () => {
  assert.match(WORKFLOW, /github\.event_name == 'pull_request' &&\n\s+\(github\.event\.action == 'opened' \|\| github\.event\.action == 'edited'\) &&\n\s+github\.event\.pull_request\.user\.id == 253313177\)/);
  assert.match(WORKFLOW, /\n {6}PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}\n/);
  const r = run({ event: 'pull_request', body: 'No footer here.' });
  assert.equal(r.args, null, r.out);
});

test('the maintainer is matched by numeric account id, not by login', () => {
  for (const field of ['pull_request', 'issue', 'comment', 'review']) {
    assert.match(WORKFLOW, new RegExp(`\\n\\s+github\\.event\\.${field}\\.user\\.id == 253313177\\)`), field);
  }
  assert.equal(WORKFLOW.match(/user\.id == 253313177\)/g).length, 4, 'four conditions');
  assert.match(WORKFLOW, /\n {6}AUTHOR_ID: \$\{\{ github\.event\.review\.user\.id \|\| github\.event\.comment\.user\.id \|\| github\.event\.pull_request\.user\.id \|\| github\.event\.issue\.user\.id \}\}\n/);
  assert.match(SCRIPT, /if \[ "\$AUTHOR_ID" != "253313177" \]; then/);
  assert.doesNotMatch(WORKFLOW, /user\.login/);
  assert.doesNotMatch(WORKFLOW, /\bAUTHOR\b/);
});

// The current body: the script strips the text it reads again, not the text carried by the event.
const ENDPOINTS = {
  issues: 'repos/pacocartones/repo/issues/7',
  pull_request: 'repos/pacocartones/repo/pulls/8',
  issue_comment: 'repos/pacocartones/repo/issues/comments/101',
  pull_request_review_comment: 'repos/pacocartones/repo/pulls/comments/202',
  pull_request_review: 'repos/pacocartones/repo/pulls/8/reviews/303',
};

test('the write is made from the current body when it differs from the event body', () => {
  const r = run({ body: `Old text.\n\n${FOOTER}`, current: `New text, edited after the event.\n\n---\n${FOOTER}\n` });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.payload, { body: 'New text, edited after the event.' });
});

test('a current body without a footer is not written', () => {
  for (const current of ['Edited: the footer is gone.', '', null]) {
    const r = run({ body: `Old text.\n\n${FOOTER}`, current });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.calls.length, 1, `only the read: ${JSON.stringify(r.calls)}`);
    assert.equal(r.args, null, 'no write');
    assert.match(r.out, /current body has no AI footer/);
    assert.equal(r.summary, null, 'no summary line');
  }
});

test('a failed read fails the job and writes nothing', () => {
  const r = run({ body: `Text.\n\n${FOOTER}`, getFails: true });
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.calls.length, 1, JSON.stringify(r.calls));
  assert.equal(r.args, null, 'no write');
  assert.equal(r.payload, null);
  assert.match(r.out, /::error::Could not read the current body/);
});

test('the read uses the endpoint the write goes to, for each of the five events', () => {
  for (const [event, endpoint] of Object.entries(ENDPOINTS)) {
    const r = run({ event, body: `Text.\n\n${FOOTER}` });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.calls.length, 2, `${event}: ${JSON.stringify(r.calls)}`);
    assert.deepEqual(r.calls[0], ['api', endpoint], `${event}: a GET, no -X`);
    assert.ok(r.calls[1].includes(endpoint) && r.calls[1].includes('--input'), `${event}: ${r.calls[1]}`);
  }
});

test('the current body is kept byte for byte: CRLF, no added newline', () => {
  // jq -j writes the string as it is; jq -r would add a newline (trimmed at the end anyway, so say it here).
  assert.match(SCRIPT, /\njq -j '\.body \/\/ ""' "\$RUNNER_TEMP\/current\.json" > "\$RUNNER_TEMP\/body\.md"\n/);
  assert.equal(cleaned('x\n\nGenerated with Claude Code', { current: `Line one.\r\nLine two \t\r\n\r\n---\r\n${FOOTER}\r\n` }), 'Line one.\r\nLine two \t');
  assert.equal(cleaned('x\n\nGenerated with Claude Code', { current: `Kept\twith no final newline\n${FOOTER}\nTail` }), 'Kept\twith no final newline\nTail');
  assert.equal(cleaned('x\n\nGenerated with Claude Code', { current: `Résumé ✅\t\n${FOOTER}\nTail  ` }), 'Résumé ✅\t\nTail  ', 'tabs, trailing spaces, non-ASCII');
});

test('no footer in the event body makes no API call at all, whatever the current body', () => {
  for (const event of Object.keys(ENDPOINTS)) {
    const r = run({ event, body: 'No footer here.', current: `Has one now.\n\n${FOOTER}` });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, [], event);
  }
});

// Stacked footers.
const OTHER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';

test('two footers after a --- separator take it with them, with and without a blank line between', () => {
  assert.equal(cleaned(`Done.\n\n---\n${FOOTER}\n${OTHER}`), 'Done.', 'no blank line');
  assert.equal(cleaned(`Done.\n\n---\n${FOOTER}\n\n${OTHER}\n`), 'Done.', 'a blank line between');
  assert.equal(cleaned(`Done.\r\n\r\n---\r\n\r\n${FOOTER}\r\n \t\r\n${OTHER}\r\n${FOOTER}\r\n`), 'Done.', 'three, CRLF, blanks between');
  assert.equal(cleaned(`---\n${FOOTER}\n${OTHER}`), '', 'first line of the body');
  assert.equal(cleaned(`Title\n---\n${FOOTER}\n${OTHER}`), 'Title\n---', 'a heading underline stays');
  assert.equal(cleaned(`Done.\n\n---\nNote.\n${FOOTER}\n${OTHER}`), 'Done.\n\n---\nNote.', 'text between stays');
});

test('two footers after text keep the text', () => {
  assert.equal(cleaned(`Done.\n\n${FOOTER}\n${OTHER}`), 'Done.');
  assert.equal(cleaned(`Done.\n${FOOTER}\n\n${OTHER}\n\n`), 'Done.');
});
