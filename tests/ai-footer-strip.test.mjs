// The script inside .github/workflows/ai-footer-strip.yml, run as written there. A fake `gh`
// on PATH records every API call instead of sending it: its arguments, what it printed on
// stdout and stderr, and the payload of a write. It answers the n-th GET with the n-th answer the
// case gives (the last one again after that), as the real gh does with -i: the status line, the
// headers, a blank line, then the JSON. A case can make a read or the write fail with any HTTP
// status, or with no answer at all. So each case shows what the workflow would read and write.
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

// Call n leaves calls/n.args (one argument per line), calls/n.out and calls/n.err (what it
// printed) and, for a write (--input), calls/n.input (the payload). A call without --input is a
// read; the k-th read answers from answers/read-k, or answers/read-last when there is no such file.
const FAKE_GH = [
  '#!/bin/sh',
  'd=$FAKE_DIR',
  'n=$(( $(ls "$d/calls" | grep -c "\\.args$") + 1 ))',
  'printf \'%s\\n\' "$@" > "$d/calls/$n.args"',
  'include=0 input= prev=',
  'for a in "$@"; do',
  '  case "$a" in -i|--include) include=1 ;; esac',
  '  if [ "$prev" = --input ]; then input=$a; fi',
  '  prev=$a',
  'done',
  'if [ -n "$input" ]; then',
  '  cat "$input" > "$d/calls/$n.input"',
  '  r="$d/answers/write"',
  'else',
  '  k=$(( $(ls "$d/reads" | wc -l) + 1 ))',
  '  : > "$d/reads/$k"',
  '  r="$d/answers/read-$k"',
  '  if [ ! -e "$r.code" ]; then r="$d/answers/read-last"; fi',
  'fi',
  '{ if [ "$include" = 1 ]; then cat "$r.head"; fi; cat "$r.out"; } > "$d/calls/$n.out"',
  'cat "$r.err" > "$d/calls/$n.err"',
  'cat "$d/calls/$n.out"',
  'cat "$d/calls/$n.err" >&2',
  'exit "$(cat "$r.code")"',
  '',
].join('\n');

// The real perl and cmp: a stand-in that fails one of their calls passes the others on to them.
const REAL = Object.fromEntries(['perl', 'cmp'].map((tool) => [tool, spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim()]));

/** A perl that fails the `step` ('first' or 'second') of the `at`-th look for a footer, and prints nothing then. */
const failingPerl = (step, at) => [
  '#!/bin/sh',
  'case "$*" in',
  "  *'my $footer'*) step=first; : > \"$FAKE_DIR/looks/$(( $(ls \"$FAKE_DIR/looks\" | wc -l) + 1 ))\" ;;",
  "  *' -pe '*) step=second ;;",
  '  *) step=other ;;',
  'esac',
  `if [ "$step" = ${step} ] && [ "$(ls "$FAKE_DIR/looks" | wc -l)" -eq ${at} ]; then exit 1; fi`,
  `exec ${REAL.perl} "$@"`,
  '',
].join('\n');

/** A cmp that answers 2 (trouble) when one of its files is `file`. */
const failingCmp = (file) => ['#!/bin/sh', `case "$*" in *${file}*) exit 2 ;; esac`, `exec ${REAL.cmp} "$@"`, ''].join('\n');

// Words that must never reach the log, the summary or an argument of gh: the title the API
// returns with every item, and what gh prints on a failed call (here with a canary in it, to show
// that the script never relays gh's own output).
const TITLE = 'Title canary QWV-TITLE';
const GH_CANARY = 'QWV-GH-OUTPUT';
const REASONS = { 200: 'OK', 403: 'Forbidden', 404: 'Not Found', 410: 'Gone', 500: 'Internal Server Error' };

/**
 * One answer of the fake gh. A string or null is a 200 with that body (null: a JSON null);
 * { status } is a failed call with that HTTP status; { none: true } is a call that got no answer.
 */
function answer(spec) {
  if (spec !== null && typeof spec === 'object' && spec.none) {
    return { code: 1, head: '', out: '', err: `error connecting to api.github.com ${GH_CANARY}\n` };
  }
  const status = spec !== null && typeof spec === 'object' ? spec.status : 200;
  const head = `HTTP/1.1 ${status} ${REASONS[status] ?? 'Status'}\nContent-Type: application/json; charset=utf-8\r\nX-Github-Request-Id: 0000:1111\r\n\r\n`;
  if (status >= 200 && status < 300) {
    const json = spec !== null && typeof spec === 'object' ? spec.json : { id: 1, title: TITLE, body: spec, user: { id: 253313177 } };
    return { code: 0, head, out: JSON.stringify(json), err: '' };
  }
  const message = spec.message ?? `${REASONS[status] ?? 'Error'} ${GH_CANARY}`;
  return { code: 1, head, out: JSON.stringify({ message, status: String(status) }), err: `gh: ${message} (HTTP ${status})\n` };
}

/**
 * Run the script for one event. `reads` are the answers to the GETs in order (the last one repeats;
 * by default [body]), `write` the answer to the write (by default a 200 that returns the item).
 * `onPr` runs issue_comment on a pull request instead of an issue. `tools` are stand-ins for other
 * commands, { name: shell script }, put before the real ones on PATH.
 * Returns { code, out, calls, reads, writes, args, payload, summary }: calls holds every gh call as
 * { args, out, err, input }; args and payload are those of the write, null when nothing was written.
 */
function run({ event = 'issue_comment', body, reads = [body], write = { status: 200, json: { id: 1, title: TITLE, body: 'written' } }, authorId = '253313177', maintainerId = '253313177', extraIds = '', onPr = false, tools = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-footer-'));
  try {
    const bin = join(dir, 'bin');
    for (const sub of ['bin', 'calls', 'reads', 'answers', 'looks']) mkdirSync(join(dir, sub));
    const put = (name, a) => { for (const k of ['code', 'head', 'out', 'err']) writeFileSync(join(dir, 'answers', `${name}.${k}`), String(a[k])); };
    reads.forEach((spec, i) => put(`read-${i + 1}`, answer(spec)));
    put('read-last', answer(reads[reads.length - 1]));
    put('write', answer(write));
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    for (const [name, text] of Object.entries(tools)) {
      writeFileSync(join(bin, name), text);
      chmodSync(join(bin, name), 0o755);
    }
    const script = join(dir, 'strip.sh');
    writeFileSync(script, SCRIPT);
    const runnerTemp = join(dir, 'tmp');
    mkdirSync(runnerTemp);
    const summary = join(dir, 'summary.md');
    // Only what the job's env gives the step: ids, the event name, the repository and the URL.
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
      MAINTAINER_ID: maintainerId,
      EXTRA_IDS: extraIds,
      ISSUE: '7', PR: '', COMMENT_ID: '', REVIEW_ID: '', URL: '',
    };
    if (event === 'issues') Object.assign(env, { URL: 'https://github.com/pacocartones/repo/issues/7' });
    if (event === 'pull_request') Object.assign(env, { ISSUE: '', PR: '8', URL: 'https://github.com/pacocartones/repo/pull/8' });
    if (event === 'issue_comment') Object.assign(env, { COMMENT_ID: '101', URL: 'https://github.com/pacocartones/repo/issues/7#issuecomment-101' });
    if (event === 'issue_comment' && onPr) Object.assign(env, { ISSUE: '8', URL: 'https://github.com/pacocartones/repo/pull/8#issuecomment-101' });
    if (event === 'pull_request_review_comment') Object.assign(env, { ISSUE: '', PR: '8', COMMENT_ID: '202', URL: 'https://github.com/pacocartones/repo/pull/8#discussion_r202' });
    if (event === 'pull_request_review') Object.assign(env, { ISSUE: '', PR: '8', REVIEW_ID: '303', URL: 'https://github.com/pacocartones/repo/pull/8#pullrequestreview-303' });
    const res = spawnSync('bash', ['-e', script], { cwd: dir, encoding: 'utf8', env });
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
    const calls = readdirSync(join(dir, 'calls')).filter((f) => f.endsWith('.args')).map((f) => Number(f.split('.')[0]))
      .sort((a, b) => a - b)
      .map((n) => ({ args: read(`calls/${n}.args`).replace(/\n$/, '').split('\n'), out: read(`calls/${n}.out`), err: read(`calls/${n}.err`), input: read(`calls/${n}.input`) }));
    const writes = calls.filter((c) => c.input !== null);
    return {
      code: res.status,
      out: res.stdout + res.stderr,
      calls,
      reads: calls.filter((c) => c.input === null),
      writes,
      args: writes.length ? writes[0].args : null,
      payload: writes.length ? JSON.parse(writes[0].input) : null,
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
  // The forms pr-description already rejects: a colon after "by", emphasis around the tool name.
  'Generated by: Claude Code',
  'Generated with: [Claude Code](https://claude.ai/code)',
  'Generated with **Claude Code**',
  'Generated with *Claude Code*',
  'Generated by _Claude Code_.',
  'Generated with _[Claude Code](https://claude.com/claude-code)_',
  '🤖 Generated with **[Claude Code](https://claude.com/claude-code)**',
  '_Generated by: **Claude Code**_',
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
    // Other tools stay: this pattern covers Claude Code only.
    'Generated by: Copilot',
    'Generated with **Cursor**',
    'Generated by: ChatGPT',
    // The tool name as a prefix of a longer word, and emphasis with text after it.
    'generated by: cursory review',
    'Generated by: a airflow DAG',
    'Generated with **Claude Code** for issue 4',
    'Generated by: Claude Codes',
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

test('a body without a footer is not touched: one read, no write', () => {
  const r = run({ body: 'Plain text.\n\n\n' });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 1, `only the read: ${JSON.stringify(r.calls.map((c) => c.args))}`);
  assert.equal(r.args, null, 'no write');
  assert.match(r.out, /no AI footer/);
  assert.equal(r.summary, null, 'no summary line');
  const empty = run({ body: '' });
  assert.equal(empty.calls.length, 1, 'an empty body: one read');
  assert.equal(empty.args, null, 'an empty body: no write');
});

test('only the maintainer account is edited', () => {
  for (const authorId of ['12345678', '1253313177', '2533131770', '']) {
    const r = run({ body: 'Hi.\n\nGenerated with Claude Code', authorId });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, [], `author id ${JSON.stringify(authorId)}: no API call`);
  }
  assert.notEqual(run({ body: 'Hi.\n\nGenerated with Claude Code' }).args, null, 'the maintainer id is edited');
});

test('another maintainer-id: its account is edited, the default account is not', () => {
  const body = 'Hi.\n\nGenerated with Claude Code';
  const other = run({ body, authorId: '42', maintainerId: '42' });
  assert.equal(other.code, 0, other.out);
  assert.deepEqual(other.payload, { body: 'Hi.' }, 'author 42 is edited');
  const paco = run({ body, authorId: '253313177', maintainerId: '42' });
  assert.equal(paco.code, 0, paco.out);
  assert.deepEqual(paco.calls, [], 'author 253313177: no API call');
  assert.match(paco.out, /not written by the maintainer account/);
});

test('an empty maintainer-id edits nobody and makes no API call', () => {
  for (const authorId of ['253313177', '42', '']) {
    const r = run({ body: 'Hi.\n\nGenerated with Claude Code', authorId, maintainerId: '' });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls, [], `author id ${JSON.stringify(authorId)}: no API call`);
    assert.match(r.out, /not written by the maintainer account/);
  }
});

test('this repository\'s caller passes no input: the second maintainer\'s id comes from the default', () => {
  const caller = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/ai-footer-caller.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(caller, /\n {4}uses: \.\/\.github\/workflows\/ai-footer-strip\.yml\n/);
  assert.doesNotMatch(caller, /^ {4}with:/m);
  assert.doesNotMatch(caller, /261010486/);
});

// The default extra-ids, as the workflow declares it: what a caller that passes no input gets.
const DEFAULT_EXTRA_IDS = WORKFLOW.match(/\n {6}extra-ids:\n(?: {8}.*\n)*? {8}default: '([^']*)'\n/)[1];

test('with no caller input, the second maintainer\'s text is edited; an empty extra-ids turns that off', () => {
  const body = 'Hi.\n\nGenerated with Claude Code';
  const second = run({ body, authorId: '261010486', extraIds: DEFAULT_EXTRA_IDS });
  assert.equal(second.code, 0, second.out);
  assert.deepEqual(second.payload, { body: 'Hi.' }, 'the second maintainer\'s account is edited');
  assert.notEqual(run({ body, extraIds: DEFAULT_EXTRA_IDS }).payload, null, 'the maintainer-id account too');
  for (const authorId of ['12345678', '26101048', '2610104860']) {
    assert.deepEqual(run({ body, authorId, extraIds: DEFAULT_EXTRA_IDS }).calls, [], `author ${authorId}: no API call`);
  }
  assert.deepEqual(run({ body, authorId: '261010486', extraIds: '' }).calls, [], 'empty extra-ids: only maintainer-id');
});

// extra-ids: more maintainer accounts, by numeric id; any other account is still never edited.
test('with extra-ids, each listed account is edited and the maintainer-id account still is', () => {
  const body = 'Hi.\n\nGenerated with Claude Code';
  for (const extraIds of ['261010486', '42 261010486', '  261010486  42 ', 'x 261010486']) {
    const second = run({ body, authorId: '261010486', extraIds });
    assert.equal(second.code, 0, second.out);
    assert.deepEqual(second.payload, { body: 'Hi.' }, `extra-ids ${JSON.stringify(extraIds)}: the listed account is edited`);
    assert.notEqual(run({ body, extraIds }).payload, null, `extra-ids ${JSON.stringify(extraIds)}: the maintainer-id account too`);
  }
  const onlyExtra = run({ body, authorId: '261010486', maintainerId: '', extraIds: '261010486' });
  assert.deepEqual(onlyExtra.payload, { body: 'Hi.' }, 'an empty maintainer-id leaves the extra ids');
});

test('with extra-ids, any other account is still never edited', () => {
  const body = 'Hi.\n\nGenerated with Claude Code';
  for (const authorId of ['12345678', '26101048', '2610104860', '1261010486', '']) {
    for (const extraIds of ['261010486', '261010486 42']) {
      const r = run({ body, authorId, extraIds });
      assert.equal(r.code, 0, r.out);
      assert.deepEqual(r.calls, [], `author ${JSON.stringify(authorId)}, extra-ids ${JSON.stringify(extraIds)}: no API call`);
      assert.match(r.out, /not written by the maintainer account/);
    }
  }
  for (const extraIds of ['', ' ', 'abc', '261010486x', '-1', '*']) {
    const r = run({ body, authorId: '261010486', extraIds });
    assert.deepEqual(r.calls, [], `extra-ids ${JSON.stringify(extraIds)}: no API call`);
  }
  assert.deepEqual(run({ body, authorId: '', maintainerId: '', extraIds: '' }).calls, [], 'no ids at all: no API call');
});

test('the extra-ids input defaults to the second maintainer\'s id and reaches the script only through env', () => {
  assert.match(WORKFLOW, /\n {6}extra-ids:\n(?: {8}.*\n)*? {8}type: string\n(?: {8}.*\n)*? {8}default: '261010486'\n/);
  assert.equal(DEFAULT_EXTRA_IDS, '261010486');
  assert.match(WORKFLOW, /\n {6}MAINTAINER_ID: \$\{\{ inputs\.maintainer-id \}\}\n {6}EXTRA_IDS: \$\{\{ inputs\.extra-ids \}\}\n/);
  assert.equal((WORKFLOW.match(/inputs\.extra-ids/g) ?? []).length, 5, 'the four conditions and the env line');
});

// Under set -u, bash before 4.4 stops on "${extra_ids[@]}" of an empty array as an unbound
// variable; bash 5 does not, so the tests that run the step cannot show it: pin the guarded form.
test('the loop over EXTRA_IDS uses the guarded array expansion, safe under set -u on old bash', () => {
  assert.ok(WORKFLOW.includes('for extra_id in ${extra_ids[@]+"${extra_ids[@]}"}; do'), 'the guarded form is there');
  assert.ok(!WORKFLOW.includes('in "${extra_ids[@]}"'), 'the bare form is gone');
});

test('the maintainer-id input defaults to 253313177 and reaches the script only through env', () => {
  assert.match(WORKFLOW, /\n {6}maintainer-id:\n(?: {8}.*\n)*? {8}type: string\n(?: {8}.*\n)*? {8}default: '253313177'\n/);
  assert.match(WORKFLOW, /\n {6}AUTHOR_ID: .*\n {6}MAINTAINER_ID: \$\{\{ inputs\.maintainer-id \}\}\n/);
  assert.equal((WORKFLOW.match(/inputs\.maintainer-id/g) ?? []).length, 5, 'the four conditions and the env line');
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

test('a pull request description is covered: the job runs on pull_request opened and edited by a maintainer', () => {
  assert.match(WORKFLOW, /github\.event_name == 'pull_request' &&\n\s+\(github\.event\.action == 'opened' \|\| github\.event\.action == 'edited'\) &&\n\s+\(github\.event\.pull_request\.user\.id == inputs\.maintainer-id \|\|\n/);
  const r = run({ event: 'pull_request', body: 'No footer here.' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.calls.map((c) => c.args), [['api', '-i', 'repos/pacocartones/repo/pulls/8']]);
});

test('the maintainer is matched by numeric account id, not by login', () => {
  for (const field of ['pull_request', 'issue', 'comment', 'review']) {
    const id = `github\\.event\\.${field}\\.user\\.id`;
    assert.match(WORKFLOW, new RegExp(`\\n\\s+\\(${id} == inputs\\.maintainer-id \\|\\|\\n\\s+contains\\(format\\(' \\{0\\} ', inputs\\.extra-ids\\), format\\(' \\{0\\} ', ${id}\\)\\)\\)\\)`), field);
  }
  assert.equal((WORKFLOW.match(/user\.id == inputs\.maintainer-id \|\|/g) ?? []).length, 4, 'four conditions');
  assert.equal((WORKFLOW.match(/format\(' \{0\} ', inputs\.extra-ids\)/g) ?? []).length, 4, 'four extra-ids conditions');
  assert.doesNotMatch(WORKFLOW, /user\.id == 253313177/, 'no condition keeps the literal id');
  assert.match(WORKFLOW, /\n {6}AUTHOR_ID: \$\{\{ github\.event\.review\.user\.id \|\| github\.event\.comment\.user\.id \|\| github\.event\.pull_request\.user\.id \|\| github\.event\.issue\.user\.id \}\}\n/);
  assert.match(SCRIPT, /\n\s*if \[ -n "\$MAINTAINER_ID" \] && \[ "\$AUTHOR_ID" = "\$MAINTAINER_ID" \]; then maintainer=1; fi\n/);
  assert.match(SCRIPT, /\n\s*if \[\[ \$extra_id =~ \^\[0-9\]\+\$ \]\] && \[ "\$AUTHOR_ID" = "\$extra_id" \]; then maintainer=1; fi\n/);
  assert.doesNotMatch(SCRIPT, /253313177/, 'no script line keeps the literal id');
  assert.doesNotMatch(WORKFLOW, /user\.login/);
  assert.doesNotMatch(WORKFLOW, /\bAUTHOR\b/);
});

// The job itself: its name, permissions, inputs and the four if conditions. A pull request from
// someone else's fork never starts the job because these conditions require a maintainer's account
// id (maintainer-id, or a word of extra-ids padded with spaces); this test pins them.
test('the job, its name, permissions, inputs and four if conditions', () => {
  const job = [
    '  strip:',
    '    name: strip AI footer',
    '    # A maintainer account by numeric id (maintainer-id, or a word of extra-ids padded with',
    '    # spaces); a renamed account keeps its id. The script checks the id again.',
    '    if: >-',
    "      (github.event_name == 'pull_request' &&",
    "        (github.event.action == 'opened' || github.event.action == 'edited') &&",
    '        (github.event.pull_request.user.id == inputs.maintainer-id ||',
    "          contains(format(' {0} ', inputs.extra-ids), format(' {0} ', github.event.pull_request.user.id)))) ||",
    "      (github.event_name == 'issues' &&",
    "        (github.event.action == 'opened' || github.event.action == 'edited') &&",
    '        (github.event.issue.user.id == inputs.maintainer-id ||',
    "          contains(format(' {0} ', inputs.extra-ids), format(' {0} ', github.event.issue.user.id)))) ||",
    "      ((github.event_name == 'issue_comment' || github.event_name == 'pull_request_review_comment') &&",
    "        (github.event.action == 'created' || github.event.action == 'edited') &&",
    '        (github.event.comment.user.id == inputs.maintainer-id ||',
    "          contains(format(' {0} ', inputs.extra-ids), format(' {0} ', github.event.comment.user.id)))) ||",
    "      (github.event_name == 'pull_request_review' &&",
    "        (github.event.action == 'submitted' || github.event.action == 'edited') &&",
    '        (github.event.review.user.id == inputs.maintainer-id ||',
    "          contains(format(' {0} ', inputs.extra-ids), format(' {0} ', github.event.review.user.id))))",
    "    runs-on: ${{ github.event.repository.private && github.event_name != 'pull_request_target' && fromJSON(inputs.runner) || 'ubuntu-latest' }}",
    '    timeout-minutes: 3',
    '    defaults:',
    '      run:',
    '        shell: bash',
    '    permissions:',
    '      issues: write',
    '      pull-requests: write',
  ].join('\n');
  assert.ok(WORKFLOW.includes(`\njobs:\n${job}\n`), 'the job header');
  assert.match(WORKFLOW, /\non:\n {2}workflow_call:\n {4}inputs:\n {6}maintainer-id:\n(?: {8}.*\n)+ {6}extra-ids:\n(?: {8}.*\n)+ {6}runner:\n/);
  assert.equal((WORKFLOW.match(/^ {6}[\w-]+:\n {8}description:/gm) ?? []).length, 3, 'three inputs: maintainer-id, extra-ids and runner');
});

// Where each event is read and written. The fake answers every endpoint the same way, so the
// arguments of each call are what shows that the item itself is read, not its issue or pull request.
const ENDPOINTS = {
  issues: 'repos/pacocartones/repo/issues/7',
  pull_request: 'repos/pacocartones/repo/pulls/8',
  issue_comment: 'repos/pacocartones/repo/issues/comments/101',
  pull_request_review_comment: 'repos/pacocartones/repo/pulls/comments/202',
  pull_request_review: 'repos/pacocartones/repo/pulls/8/reviews/303',
};

test('a footer: two reads of the endpoint the write goes to, then one write, for each of the five events', () => {
  for (const [event, endpoint] of Object.entries(ENDPOINTS)) {
    const r = run({ event, body: `Text.\n\n${FOOTER}` });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls.map((c) => c.args.slice(0, 3)), [['api', '-i', endpoint], ['api', '-i', endpoint], ['api', '-i', '-X']], event);
    assert.equal(r.calls.length, 3, event);
    assert.deepEqual(r.calls[0].args, ['api', '-i', endpoint], `${event}: a GET, no -X`);
    assert.deepEqual(r.calls[1].args, ['api', '-i', endpoint], `${event}: a second GET right before the write`);
    assert.ok(r.calls[2].args.includes(endpoint) && r.calls[2].args.includes('--input'), `${event}: ${r.calls[2].args}`);
  }
});

test('no footer: one read and no write, for each of the five events', () => {
  for (const [event, endpoint] of Object.entries(ENDPOINTS)) {
    const r = run({ event, body: 'No footer here.' });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.calls.map((c) => c.args), [['api', '-i', endpoint]], event);
    assert.match(r.out, /no AI footer/, event);
  }
});

test('comments and reviews read their own endpoint, never the issue or the pull request', () => {
  const cases = [
    ['issue_comment', false, 'repos/pacocartones/repo/issues/comments/101'],
    ['issue_comment', true, 'repos/pacocartones/repo/issues/comments/101'],
    ['pull_request_review_comment', false, 'repos/pacocartones/repo/pulls/comments/202'],
    ['pull_request_review', false, 'repos/pacocartones/repo/pulls/8/reviews/303'],
  ];
  for (const [event, onPr, endpoint] of cases) {
    for (const body of ['No footer.', `Text.\n\n${FOOTER}`]) {
      const r = run({ event, onPr, body });
      const label = `${event}${onPr ? ' on a pull request' : ''}, ${JSON.stringify(body)}`;
      assert.equal(r.code, 0, r.out);
      for (const c of r.calls) {
        const at = c.args.indexOf(endpoint);
        assert.ok(at > 0, `${label}: ${c.args}`);
        assert.ok(!c.args.some((x) => /^repos\/pacocartones\/repo\/(?:issues|pulls)\/[0-9]+$/.test(x)), `${label}: ${c.args}`);
      }
    }
  }
});

test('the write is made from the second read: a body changed between the reads is stripped and written', () => {
  const r = run({ reads: [`Old text.\n\n${FOOTER}`, `New text, edited after the event.\n\n---\n${FOOTER}\n`] });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.reads.length, 3, 'read, read (changed), read (same): then write');
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.payload, { body: 'New text, edited after the event.' });
  const twice = run({ reads: [`A.\n\n${FOOTER}`, `B.\n\n${FOOTER}`, `C.\n\n${FOOTER}`, `C.\n\n${FOOTER}`] });
  assert.equal(twice.code, 0, twice.out);
  assert.equal(twice.reads.length, 4);
  assert.deepEqual(twice.payload, { body: 'C.' }, 'changed twice, then stable: the last text is written');
});

test('a body that lost its footer between the reads is not written', () => {
  for (const current of ['Edited: the footer is gone.', '', null]) {
    const r = run({ reads: [`Old text.\n\n${FOOTER}`, current] });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.reads.length, 2, JSON.stringify(r.calls.map((c) => c.args)));
    assert.equal(r.writes.length, 0, 'no write');
    assert.match(r.out, /no AI footer/);
    assert.equal(r.summary, null, 'no summary line');
  }
});

test('a body that changes at every read fails the job after three tries and writes nothing', () => {
  const r = run({ reads: ['A', 'B', 'C', 'D', 'E', 'F'].map((t) => `${t}.\n\n${FOOTER}`) });
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.reads.length, 4, 'the first read and three more');
  assert.equal(r.writes.length, 0, 'no write');
  assert.equal(r.out.match(/::error::/g)?.length, 1, r.out);
  assert.equal(r.summary, null);
});

const KINDS = { issues: ['issue', '7'], pull_request: ['pull request', '8'], issue_comment: ['comment', '101'], pull_request_review_comment: ['review comment', '202'], pull_request_review: ['review', '303'] };

test('a read that answers 404 or 410: the item is gone, the job is green, nothing written, the kind in the log', () => {
  for (const [event, [kind, id]] of Object.entries(KINDS)) {
    for (const status of [404, 410]) {
      const body = `Text QWV-BODY.\n\n${FOOTER}`;
      for (const [when, reads] of [['first read', [{ status }]], ['second read', [body, { status }]]]) {
        const r = run({ event, reads });
        const label = `${event}, ${status} on the ${when}`;
        assert.equal(r.code, 0, `${label}: ${r.out}`);
        assert.equal(r.writes.length, 0, `${label}: no write`);
        assert.equal(r.reads.length, when === 'first read' ? 1 : 2, label);
        assert.ok(r.out.includes(`the ${kind} ${id} no longer exists (HTTP ${status}); nothing written`), `${label}: ${r.out}`);
        assert.doesNotMatch(r.out, /::error::|QWV-|Generated/, label);
      }
    }
  }
});

test('any other failed read fails the job with one ::error:: line and writes nothing', () => {
  const body = `Text QWV-BODY.\n\n${FOOTER}`;
  const failures = [{ status: 403 }, { status: 500 }, { none: true },
    // The status is the one of gh's status line, not words of the answer.
    { status: 403, message: 'HTTP/1.1 404 Not Found (HTTP 410)' }];
  for (const fail of failures) {
    for (const [when, reads] of [['first read', [fail]], ['second read', [body, fail]], ['third read', [body, `Changed.\n\n${FOOTER}`, fail]]]) {
      const r = run({ reads });
      const label = `${JSON.stringify(fail)} on the ${when}`;
      assert.notEqual(r.code, 0, `${label}: ${r.out}`);
      assert.equal(r.writes.length, 0, `${label}: no write`);
      assert.equal(r.out.match(/::error::/g)?.length, 1, `${label}: ${r.out}`);
      assert.match(r.out, fail.none ? /::error::Could not read the comment 101 \(no answer\)/ : /::error::Could not read the comment 101 \(HTTP (?:403|500)\)/, label);
      assert.doesNotMatch(r.out, /no longer exists/, label);
    }
  }
});

test('a 200 whose answer is not an item fails the job and writes nothing', () => {
  for (const json of ['not json', [1, 2]]) {
    const r = run({ reads: [{ status: 200, json }] });
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.writes.length, 0);
    assert.equal(r.out.match(/::error::/g)?.length, 1, r.out);
  }
});

// A condition (`if`, `||`) turns `set -e` off, also inside the function it calls: a tool that fails
// while the script looks for a footer must stop it, or an empty file would be taken for the new text.
const WITH_FOOTER = `Text QWV-BODY.\n\n${FOOTER}`;
const WITHOUT_FOOTER = 'Text QWV-BODY, no footer.';
for (const [what, tools, reads, readCount] of [
  ['the first step of strip fails', { perl: failingPerl('first', 1) }, [WITH_FOOTER], 1],
  ['the first step of strip fails on a body with no footer', { perl: failingPerl('first', 1) }, [WITHOUT_FOOTER], 1],
  ['only the second step of strip fails', { perl: failingPerl('second', 1) }, [WITH_FOOTER], 1],
  ['the first step fails after the body changed', { perl: failingPerl('first', 2) }, [`Old.\n\n${FOOTER}`, WITH_FOOTER], 2],
  ['the second step fails after the body changed', { perl: failingPerl('second', 2) }, [`Old.\n\n${FOOTER}`, WITH_FOOTER], 2],
  ['cmp cannot compare the body with the stripped one', { cmp: failingCmp('stripped.md') }, [WITH_FOOTER], 1],
  ['cmp cannot compare a body with no footer with the stripped one', { cmp: failingCmp('stripped.md') }, [WITHOUT_FOOTER], 1],
  ['cmp cannot compare the two reads', { cmp: failingCmp('again.md') }, [WITH_FOOTER], 2],
]) {
  test(`${what}: the job fails with one ::error:: line and writes nothing`, () => {
    const r = run({ reads, tools });
    assert.equal(r.writes.length, 0, `no write: ${JSON.stringify(r.payload)}\n${r.out}`);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.out.match(/::error::/g)?.length, 1, r.out);
    assert.equal(r.reads.length, readCount, r.out);
    assert.doesNotMatch(r.out, /::notice::|QWV-|Generated/);
    assert.equal(r.summary, null, 'no summary line');
  });
}

test('the stand-ins for perl and cmp pass the other calls on', () => {
  for (const tools of [{ perl: failingPerl('first', 9) }, { cmp: failingCmp('no-such-file') }]) {
    const r = run({ reads: [WITH_FOOTER], tools });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.payload, { body: 'Text QWV-BODY.' });
  }
});

test('a failed write fails the job, whatever its status, with one ::error:: line', () => {
  for (const write of [{ status: 404 }, { status: 410 }, { status: 403 }, { status: 500 }, { none: true }]) {
    const r = run({ body: `Text QWV-BODY.\n\n${FOOTER}`, write });
    assert.notEqual(r.code, 0, `${JSON.stringify(write)}: ${r.out}`);
    assert.equal(r.writes.length, 1, 'one write, not retried');
    assert.equal(r.out.match(/::error::/g)?.length, 1, r.out);
    assert.match(r.out, /::error::Could not write the comment 101/);
    assert.doesNotMatch(r.out, /::notice::|QWV-|Generated/);
    assert.equal(r.summary, null, 'no summary line');
  }
});

test('a pull request from a fork of the maintainer: the read works, the write answers 403, the job fails and nothing else is written', () => {
  // On a pull request from a fork the token is read-only: GET works, PATCH or PUT answers 403.
  for (const event of ['pull_request', 'pull_request_review', 'pull_request_review_comment', 'issue_comment']) {
    const r = run({ event, onPr: true, body: `Fork change QWV-BODY "quoted".\n\n${FOOTER}`, write: { status: 403, message: `Resource not accessible by integration ${GH_CANARY}` } });
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.reads.length, 2, event);
    assert.equal(r.writes.length, 1, `${event}: one write, and no other`);
    assert.equal(r.out.match(/::error::/g)?.length, 1, r.out);
    assert.match(r.out, /::error::Could not write the .* \(HTTP 403\)\./, event);
    assert.doesNotMatch(r.out, /QWV-|Generated|Claude Code/, event);
  }
});

// No text of an item reaches the log, the summary or an argument of gh, whatever happens.
const TEXTS = {
  'only a footer': FOOTER,
  'text and a footer': `Release notes QWV-BODY-1.\n\n---\n${FOOTER}\n`,
  'CRLF, emoji and quotes': `Line "QWV-BODY-2" with 'single' and \`back\` quotes 🤖✅\r\n$(echo QWV-BODY-3) %s \\n\r\n\r\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\r\n`,
  'no footer': 'Plain QWV-BODY-4 "text" 🤖\r\n',
};
const SCENARIOS = {
  'written': (b) => ({ reads: [b] }),
  'changed between reads': (b) => ({ reads: [b, `Changed QWV-BODY-5.\n\n${FOOTER}`] }),
  'changing at every read': (b) => ({ reads: [b, `QWV-A.\n\n${FOOTER}`, `QWV-B.\n\n${FOOTER}`, `QWV-C.\n\n${FOOTER}`, `QWV-D.\n\n${FOOTER}`] }),
  'first read 404': () => ({ reads: [{ status: 404 }] }),
  'second read 410': (b) => ({ reads: [b, { status: 410 }] }),
  'first read 403': () => ({ reads: [{ status: 403 }] }),
  'second read 500': (b) => ({ reads: [b, { status: 500 }] }),
  'second read no answer': (b) => ({ reads: [b, { none: true }] }),
  'write 403': (b) => ({ reads: [b], write: { status: 403 } }),
  'write 404': (b) => ({ reads: [b], write: { status: 404 } }),
};
const LEAK = /QWV-|Generated|Claude Code|claude\.(?:ai|com)|🤖|✅/i;

test('no text of an item reaches the log, the summary or the arguments of gh, for every event, text and outcome', () => {
  for (const event of Object.keys(KINDS)) {
    for (const [textName, text] of Object.entries(TEXTS)) {
      for (const [scenario, make] of Object.entries(SCENARIOS)) {
        const r = run({ event, ...make(text) });
        const label = `${event}, ${textName}, ${scenario}`;
        assert.doesNotMatch(r.out, LEAK, `${label}: log ${r.out}`);
        assert.doesNotMatch(r.summary ?? '', LEAK, `${label}: summary ${r.summary}`);
        for (const c of r.calls) assert.doesNotMatch(c.args.join('\n'), LEAK, `${label}: arguments ${c.args}`);
        assert.ok(r.calls.length > 0, `${label}: the text is read`);
      }
    }
  }
});

test('the workflow passes no text to the job: no body or title in an expression or in env', () => {
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*\.(?:body|title)\b[^}]*\}\}/, 'no ${{ … .body }} or ${{ … .title }}');
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*(?:toJSON|\[\s*['"](?:body|title)['"]\s*\])[^}]*\}\}/i, 'no toJSON or bracket form');
  assert.doesNotMatch(WORKFLOW, /\b(?:ISSUE|COMMENT|REVIEW|PR)_BODY\b/, 'the four body variables are gone');
  const env = WORKFLOW.match(/\n {4}env:\n((?: {6}.*\n)+)/)[1].split('\n').filter(Boolean).map((l) => l.trim().split(':')[0]);
  assert.deepEqual(env, ['GH_TOKEN', 'REPO', 'EVENT', 'AUTHOR_ID', 'MAINTAINER_ID', 'EXTRA_IDS', 'ISSUE', 'PR', 'COMMENT_ID', 'REVIEW_ID', 'URL'], 'ids, the event, the repository and the URL only');
  assert.doesNotMatch(SCRIPT, /GITHUB_EVENT_PATH/, 'not from the event file either');
});

test('gh output is never shown: every gh call sends stdout and stderr to a file', () => {
  const calls = SCRIPT.split('\n').filter((l) => /\bgh api\b/.test(l));
  assert.ok(calls.length >= 2, calls.join('\n'));
  for (const l of calls) assert.match(l, /gh api -i .*> "\$RUNNER_TEMP\/[\w.]+" 2> "\$RUNNER_TEMP\/[\w.]+"/, l);
});

test('a body that looks like an HTTP status line is read and stripped as text', () => {
  assert.equal(cleaned(`HTTP/1.1 404 Not Found\n(HTTP 410)\n\n${FOOTER}`), 'HTTP/1.1 404 Not Found\n(HTTP 410)');
});

test('the current body is kept byte for byte: CRLF, no added newline', () => {
  // jq -j writes the string as it is; jq -r would add a newline (trimmed at the end anyway, so say it here).
  assert.match(SCRIPT, /jq -j '\.body \/\/ ""' "\$RUNNER_TEMP\/read\.json" > "\$1"/);
  assert.equal(cleaned(`Line one.\r\nLine two \t\r\n\r\n---\r\n${FOOTER}\r\n`), 'Line one.\r\nLine two \t');
  assert.equal(cleaned(`Kept\twith no final newline\n${FOOTER}\nTail`), 'Kept\twith no final newline\nTail');
  assert.equal(cleaned(`Résumé ✅\t\n${FOOTER}\nTail  `), 'Résumé ✅\t\nTail  ', 'tabs, trailing spaces, non-ASCII');
  // Two reads that differ only by a final newline are not the same body.
  const r = run({ reads: [`Same.\n\n${FOOTER}`, `Same.\n\n${FOOTER}\n`] });
  assert.equal(r.reads.length, 3, 'a final newline counts as a change');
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
