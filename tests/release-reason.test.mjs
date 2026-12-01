// The script inside .github/workflows/release-reason.yml, run as written there. A fake `gh` on
// PATH answers each API call from fixtures keyed by its endpoint (the last argument), as the
// real gh does with -i: the status line, the headers, a blank line, then the body. An endpoint
// with no fixture answers 404. Every call is recorded, so a case can also show what was read and
// what was not. No network, and the clock is the NOW variable the case sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/release-reason.yml'), 'utf8').replace(/\r\n/g, '\n');

/** The `run: |` block of the step with `id: <id>`, dedented. */
function stepScript(text, id) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^\\s+id: ${id}\\s*$`).test(l));
  assert.ok(at > 0, `release-reason.yml has a step with id: ${id}`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|\s*$/.test(l));
  const body = [];
  const base = lines[run].match(/^ */)[0].length;
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

const SCRIPT = stepScript(WORKFLOW, 'check');

const FAKE_GH = [
  '#!/bin/sh',
  'd=$FAKE_DIR',
  'n=$(( $(ls "$d/calls" | wc -l) + 1 ))',
  'printf \'%s\\n\' "$@" > "$d/calls/$n"',
  'include=0 last=',
  'for a in "$@"; do',
  '  case "$a" in -i|--include) include=1 ;; esac',
  '  last=$a',
  'done',
  'k=$(printf %s "$last" | md5sum | cut -c1-32)',
  'r="$d/answers/$k"',
  'if [ ! -e "$r.code" ]; then r="$d/answers/missing"; fi',
  'if [ "$include" = 1 ]; then cat "$r.head"; fi',
  'cat "$r.out"',
  'cat "$r.err" >&2',
  'exit "$(cat "$r.code")"',
  '',
].join('\n');

const REASONS = { 200: 'OK', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error' };
const GH_CANARY = 'QWV-GH-OUTPUT';
const TITLE = 'Title canary QWV-TITLE';
const BODY_CANARY = 'Body canary QWV-BODY';
const MILESTONE_CANARY = 'QWV-MILESTONE';

function answer(status, out) {
  const head = `HTTP/2.0 ${status} ${REASONS[status] ?? 'Status'}\r\nContent-Type: application/json; charset=utf-8\r\nX-Github-Request-Id: 0000:1111\r\n\r\n`;
  if (status >= 200 && status < 300) return { code: 0, head, out, err: '' };
  return { code: 1, head, out: JSON.stringify({ message: `${REASONS[status] ?? 'Error'} ${GH_CANARY}`, status: String(status) }), err: `gh: ${GH_CANARY} (HTTP ${status})\n` };
}

const REPO = 'pacocartones/repo';
const PR = '12';
const MERGE_BASE = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const HEAD_SHA = 'c'.repeat(40);
const NOW = '2026-12-01T10:00:00Z';
const DAY = 86400000;
/** An ISO date `n` UTC days before NOW's day, at `time` (by default the same time as NOW). */
const daysAgo = (n, time = '10:00:00') => `${new Date(Date.parse(NOW) - n * DAY).toISOString().slice(0, 10)}T${time}Z`;

let shaCount = 0;
const nextSha = () => (++shaCount).toString(16).padStart(40, 'd');

/**
 * A tag as the case gives it: { name, date, annotated }. A lightweight tag's ref points at a
 * commit whose committer date is `date` (its author date is a year older, to show which one is
 * read); an annotated tag's ref points at a tag object whose tagger date is `date` (the commit
 * it points at is a year older). `release` is the date of a GitHub Release, which must not count.
 */
const tag = (name, days, annotated = false) => ({ name, date: daysAgo(days), annotated });

/**
 * Run the check for one pull request.
 *   base, head, tip: the version at the merge base, the head and the base branch's tip (null: no file).
 *   file, path, prefix: the inputs. content(v): the file's text for version v.
 *   milestone: { title, open, closed } or null. body: the description (by default one reason line).
 *   tags: from tag(). extra: { endpoint: [status, text] } more fixtures.
 */
function run({
  base = '1.2.0', head = '1.2.1', tip = base, file = 'package.json', path = '.version', prefix = '',
  content = (v) => `${JSON.stringify({ name: 'pkg', version: v }, null, 2)}\n`,
  milestone = { title: 'v1.2.1', open: 1, closed: 0 }, reason = '(a)', body, tags = [tag('v1.2.0', 40)],
  extra = {}, now = NOW, prState = 'open', number = PR,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-reason-'));
  try {
    const bin = join(dir, 'bin');
    for (const sub of ['bin', 'calls', 'answers']) mkdirSync(join(dir, sub));
    const put = (endpoint, status, out) => {
      const a = answer(status, out);
      const key = endpoint === null ? 'missing' : createHash('md5').update(endpoint).digest('hex');
      for (const k of ['code', 'head', 'out', 'err']) writeFileSync(join(dir, 'answers', `${key}.${k}`), String(a[k]));
    };
    put(null, 404, '');
    const text = body ?? `${BODY_CANARY}\n\nRelease reason: ${reason}\n`;
    const ms = milestone && { number: 3, title: milestone.title, open_issues: milestone.open, closed_issues: milestone.closed, description: MILESTONE_CANARY };
    put(`repos/${REPO}/pulls/${PR}`, 200, JSON.stringify({
      number: Number(PR), state: prState, title: TITLE, body: text,
      base: { sha: BASE_SHA, ref: 'main' }, head: { sha: HEAD_SHA, ref: 'release/x' },
      // A stale snapshot, as in the event: the script reads the milestone itself.
      milestone: ms && { ...ms, title: 'stale', open_issues: 99 },
    }));
    if (ms) put(`repos/${REPO}/milestones/3`, 200, JSON.stringify(ms));
    put(`repos/${REPO}/compare/${BASE_SHA}...${HEAD_SHA}`, 200, JSON.stringify({ merge_base_commit: { sha: MERGE_BASE }, base_commit: { sha: BASE_SHA } }));
    const enc = file.split('/').map(encodeURIComponent).join('/');
    for (const [sha, v] of [[MERGE_BASE, base], [HEAD_SHA, head], [BASE_SHA, tip]]) {
      if (v !== null) put(`repos/${REPO}/contents/${enc}?ref=${sha}`, 200, content(v));
    }
    const refs = [];
    for (const t of tags) {
      const commit = nextSha();
      const older = new Date(Date.parse(t.date) - 365 * DAY).toISOString().replace(/\.000Z$/, 'Z');
      if (t.annotated) {
        const object = nextSha();
        refs.push({ ref: `refs/tags/${t.name}`, object: { sha: object, type: 'tag' } });
        put(`repos/${REPO}/git/tags/${object}`, 200, JSON.stringify({ tag: t.name, message: TITLE, tagger: { date: t.date }, object: { sha: commit, type: 'commit' } }));
      } else {
        refs.push({ ref: `refs/tags/${t.name}`, object: { sha: commit, type: 'commit' } });
      }
      put(`repos/${REPO}/git/commits/${commit}`, 200, JSON.stringify({ message: TITLE, author: { date: older }, committer: { date: t.annotated ? older : t.date } }));
    }
    const refPrefix = encodeURIComponent(`${prefix}v`);
    for (let page = 1; page === 1 || (page - 1) * 100 < refs.length; page++) {
      put(`repos/${REPO}/git/matching-refs/tags/${refPrefix}?per_page=100&page=${page}`, 200, JSON.stringify(refs.slice((page - 1) * 100, page * 100)));
    }
    for (const [endpoint, [status, out]] of Object.entries(extra)) put(endpoint, status, out);
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    const script = join(dir, 'check.sh');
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
      REPO,
      PR: number,
      VERSION_FILE: file,
      VERSION_PATH: path,
      TAG_PREFIX: prefix,
      NOW: now,
    };
    const res = spawnSync('bash', ['-e', script], { cwd: dir, encoding: 'utf8', env });
    const calls = readdirSync(join(dir, 'calls')).map(Number).sort((a, b) => a - b)
      .map((n) => readFileSync(join(dir, 'calls', String(n)), 'utf8').replace(/\n$/, '').split('\n'));
    const out = res.stdout + res.stderr;
    const sum = existsSync(summary) ? readFileSync(summary, 'utf8') : '';
    for (const canary of [TITLE, 'QWV-BODY', MILESTONE_CANARY, GH_CANARY]) {
      assert.ok(!out.includes(canary), `the log holds ${JSON.stringify(canary)}:\n${out}`);
      assert.ok(!sum.includes(canary), `the summary holds ${JSON.stringify(canary)}:\n${sum}`);
      for (const c of calls) assert.ok(!c.join(' ').includes(canary), `a gh argument holds ${canary}`);
    }
    const errors = out.split('\n').filter((l) => l.startsWith('::error'));
    return { code: res.status, out, summary: sum, calls, endpoints: calls.map((c) => c[c.length - 1]), errors };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = (r) => { assert.equal(r.code, 0, r.out); assert.deepEqual(r.errors, [], r.out); return r; };
const fails = (r, ...patterns) => {
  assert.equal(r.code, 1, r.out);
  assert.equal(r.errors.length, patterns.length, r.out);
  patterns.forEach((p, i) => assert.match(r.errors[i], p, r.out));
  return r;
};
const notRelease = (r) => {
  passes(r);
  assert.match(r.out, /not a release pull request/);
  assert.ok(!r.endpoints.some((e) => /milestones|matching-refs/.test(e)), 'nothing more is read');
  return r;
};

// Step 0: is it a release pull request?

test('the version unchanged: not a release pull request', () => {
  notRelease(run({ base: '1.2.0', head: '1.2.0' }));
});

test('the version lower at the head: not a release pull request', () => {
  notRelease(run({ base: '1.2.0', head: '1.1.9' }));
  notRelease(run({ base: '2.0.0', head: '2.0.0-rc.1' }));
  notRelease(run({ base: '2.0.0-rc.2', head: '2.0.0-rc.1' }));
});

test('the base branch already released (its tip higher than the merge base), the pull request unchanged: not a release', () => {
  const r = notRelease(run({ base: '1.2.0', head: '1.2.0', tip: '1.3.0' }));
  assert.ok(!r.endpoints.some((e) => e.includes(`ref=${BASE_SHA}`)), 'the version at the base branch tip is never read');
  assert.ok(r.endpoints.includes(`repos/${REPO}/compare/${BASE_SHA}...${HEAD_SHA}`), 'the merge base comes from compare');
  assert.ok(r.endpoints.some((e) => e.includes(`ref=${MERGE_BASE}`)));
});

test('the version file missing at the merge base: not a release pull request', () => {
  notRelease(run({ base: null, head: '1.0.0' }));
});

test('the version file missing at the head, or not a SemVer version: fails', () => {
  fails(run({ head: null }), /version file .* at the head/i);
  fails(run({ head: '1.2' }), /not a SemVer version/i);
  fails(run({ head: '1.2.3+build.1' }), /not a SemVer version/i);
  fails(run({ base: 'v1.2.0' }), /not a SemVer version/i);
});

test('SemVer precedence decides a release, pre-release identifiers included', () => {
  for (const [base, head] of [['1.2.0', '1.10.0'], ['1.0.0-rc.2', '1.0.0-rc.10'], ['1.0.0-alpha', '1.0.0-alpha.1'], ['1.0.0-alpha.beta', '1.0.0-beta'], ['1.0.0-2', '1.0.0-rc'], ['1.0.0-rc.1', '1.0.0']]) {
    const r = run({ base, head, milestone: null });
    assert.equal(r.code, 1, `${base} → ${head} is a release: ${r.out}`);
  }
  for (const [base, head] of [['1.10.0', '1.9.0'], ['1.0.0-rc.10', '1.0.0-rc.2'], ['1.0.0-beta', '1.0.0-alpha.beta'], ['1.0.0-rc', '1.0.0-2']]) {
    notRelease(run({ base, head, milestone: null }));
  }
});

// Step 1: the milestone.

test('a release without milestone fails and says to rerun or edit after setting it', () => {
  const r = fails(run({ milestone: null }), /milestone v1\.2\.1/);
  assert.match(r.errors[0], /rerun|edit/i);
});

test('a milestone titled after the pull request instead of the version fails, without printing its title', () => {
  const r = fails(run({ milestone: { title: `${TITLE}`, open: 1, closed: 0 } }), /milestone/);
  assert.match(r.errors[0], /v1\.2\.1/);
  fails(run({ milestone: { title: 'v1.2.1 ', open: 1, closed: 0 } }), /milestone/);
  fails(run({ milestone: { title: '1.2.1', open: 1, closed: 0 } }), /milestone/);
});

test('the milestone is read through the API, not from the pull request snapshot', () => {
  const r = passes(run({ reason: '(b)', milestone: { title: 'v1.2.1', open: 1, closed: 2 } }));
  assert.ok(r.endpoints.includes(`repos/${REPO}/milestones/3`));
});

// Step 2: the reason line.

test('a reason missing fails', () => {
  fails(run({ body: 'No reason here.\n' }), /Release reason: \(a\)/);
  fails(run({ body: 'Release reason: (d)\nRelease reason: a\n Release reason: (a)\nRelease reason: (a) because\n' }), /Release reason/);
  fails(run({ body: '' }), /Release reason/);
});

test('a reason given twice fails, even the same one', () => {
  fails(run({ body: 'Release reason: (a)\nRelease reason: (b)\n' }), /exactly one/);
  fails(run({ body: 'Release reason: (a)\r\nRelease reason: (a)\r\n' }), /exactly one/);
});

test('the reason line may end with spaces or CR and may sit anywhere in the description', () => {
  passes(run({ body: `Intro.\r\nRelease reason: (a)  \r\nMore.` }));
  passes(run({ body: 'Release reason: (a)' }));
});

test('every failed condition is reported, then the job fails', () => {
  fails(run({ milestone: null, body: 'nothing' }), /milestone/, /Release reason/);
});

// (a) a fix or security fix: only a patch.

test('(a) with a minor bump fails; with a patch it passes', () => {
  fails(run({ head: '1.3.0', milestone: { title: 'v1.3.0', open: 1, closed: 0 } }), /\(a\).*patch/);
  const r = passes(run());
  assert.match(r.summary, /1\.2\.0 → 1\.2\.1/);
  assert.match(r.summary, /v1\.2\.1/);
  assert.match(r.summary, /\(a\)/);
  assert.equal(r.summary.trim().split('\n').length, 1, 'one line');
});

test('(a) is a patch of the latest release tag, not of the merge-base version', () => {
  fails(run({ tags: [tag('v1.1.0', 40)] }), /\(a\).*patch/);
  fails(run({ tags: [] }), /\(a\).*patch/);
  fails(run({ tags: [tag('v1.2.1', 5)] }), /\(a\).*patch/);
});

// (b) a complete milestone.

test('(b) with an open issue fails', () => {
  fails(run({ reason: '(b)', milestone: { title: 'v1.2.1', open: 2, closed: 3 } }), /\(b\).*open/);
});

test('(b) with nothing else in the milestone fails', () => {
  fails(run({ reason: '(b)', milestone: { title: 'v1.2.1', open: 1, closed: 0 } }), /\(b\).*closed/);
});

test('(b) with one closed item passes and says how many', () => {
  const r = passes(run({ reason: '(b)', milestone: { title: 'v1.2.1', open: 1, closed: 1 } }));
  assert.match(r.summary, /\(b\).*1 closed/);
  assert.match(r.out, /1 closed/);
});

// (c) 30 days without a release.

const C = { reason: '(c)' };

test('(c) at 29 days fails, at 30 days passes', () => {
  fails(run({ ...C, tags: [tag('v1.2.0', 29)] }), /\(c\).*30/);
  passes(run({ ...C, tags: [tag('v1.2.0', 30)] }));
});

test('(c) counts UTC days, not hours', () => {
  passes(run({ ...C, now: '2026-12-01T00:01:00Z', tags: [{ name: 'v1.2.0', date: '2026-11-01T23:59:00Z' }] }));
  fails(run({ ...C, now: '2026-11-30T23:59:00Z', tags: [{ name: 'v1.2.0', date: '2026-11-01T00:01:00Z' }] }), /\(c\)/);
});

test('(c): a newer moving major tag v1 does not count', () => {
  passes(run({ ...C, tags: [tag('v1.2.0', 31), tag('v1', 1)] }));
});

test('(c): a newer pre-release tag does not count', () => {
  passes(run({ ...C, tags: [tag('v1.2.0', 31), tag('v1.2.1-rc.1', 1)] }));
});

test('(c) with no release tag fails', () => {
  fails(run({ ...C, tags: [] }), /\(c\).*no release tag/);
  fails(run({ ...C, tags: [tag('v1', 100), tag('v1.0.0-rc.1', 100)] }), /\(c\).*no release tag/);
});

test('(c): the date of a GitHub Release is never read', () => {
  const r = passes(run({ ...C, tags: [tag('v1.2.0', 31)], extra: { [`repos/${REPO}/releases/latest`]: [200, JSON.stringify({ published_at: daysAgo(1) })] } }));
  assert.ok(!r.endpoints.some((e) => /releases/.test(e)));
});

// Rule 5: 7 days after the latest minor or major.

const MINOR = { head: '1.3.0', milestone: { title: 'v1.3.0', open: 1, closed: 0 }, reason: '(c)' };

test('a minor bump 6 days after the last minor fails, 7 days passes: lightweight tag (commit date)', () => {
  const b = { ...MINOR, reason: '(b)', milestone: { title: 'v1.3.0', open: 1, closed: 4 } };
  fails(run({ ...b, tags: [tag('v1.1.0', 80), tag('v1.2.0', 6)] }), /7 days.*v1\.2\.0/);
  passes(run({ ...b, tags: [tag('v1.1.0', 80), tag('v1.2.0', 7)] }));
  // Under (c) too: v1.2.1 is the latest release, 31 days old, and v1.2.0 raised the minor.
  fails(run({ ...MINOR, tags: [tag('v1.2.0', 6), tag('v1.2.1', 31)] }), /7 days.*v1\.2\.0/);
  passes(run({ ...MINOR, tags: [tag('v1.2.0', 40), tag('v1.2.1', 31)] }));
});

test('a minor bump 6 days after the last minor fails, 7 days passes: annotated tag (tagger date)', () => {
  fails(run({ ...MINOR, reason: '(b)', milestone: { title: 'v1.3.0', open: 1, closed: 4 }, tags: [tag('v1.2.0', 6, true)] }), /7 days.*v1\.2\.0/);
  passes(run({ ...MINOR, reason: '(b)', milestone: { title: 'v1.3.0', open: 1, closed: 4 }, tags: [tag('v1.2.0', 7, true)] }));
});

test('a major bump under (b) at 6 days after the last minor fails', () => {
  fails(run({ head: '2.0.0', reason: '(b)', milestone: { title: 'v2.0.0', open: 1, closed: 4 }, tags: [tag('v1.1.0', 90), tag('v1.2.0', 6, true)] }), /7 days.*v1\.2\.0/);
});

test('the 7-day rule uses the tag that raised the minor or major, not a later patch', () => {
  // v1.2.3 is 1 day old, but v1.2.0 raised the minor 10 days ago.
  passes(run({ ...MINOR, reason: '(b)', milestone: { title: 'v1.3.0', open: 1, closed: 1 }, tags: [tag('v1.2.0', 10), tag('v1.2.3', 1)] }));
  // Without v1.2.0, the first tag of the 1.2 line raised it.
  fails(run({ ...MINOR, reason: '(b)', milestone: { title: 'v1.3.0', open: 1, closed: 1 }, tags: [tag('v1.1.0', 90), tag('v1.2.1', 3)] }), /7 days.*v1\.2\.1/);
});

test('the 7-day rule passes with no release tag at all, under (b)', () => {
  passes(run({ base: '0.9.0', head: '1.0.0', reason: '(b)', milestone: { title: 'v1.0.0', open: 1, closed: 2 }, tags: [] }));
});

test('a patch under (b) or (c) is not held by the 7-day rule', () => {
  passes(run({ reason: '(b)', milestone: { title: 'v1.2.1', open: 1, closed: 1 }, tags: [tag('v1.2.0', 1)] }));
});

// Pre-releases.

test('a pre-release head with milestone and reason passes, whatever the reason', () => {
  for (const reason of ['(a)', '(b)', '(c)']) {
    const r = passes(run({ base: '1.2.0', head: '2.0.0-rc.1', milestone: { title: 'v2.0.0', open: 5, closed: 0 }, reason, tags: [tag('v1.2.0', 1)] }));
    assert.match(r.summary, /2\.0\.0-rc\.1/);
    assert.ok(!r.endpoints.some((e) => /matching-refs/.test(e)), 'no tag is read');
  }
});

test('a pre-release head without milestone fails', () => {
  fails(run({ base: '1.2.0', head: '2.0.0-rc.1', milestone: null }), /milestone v2\.0\.0/);
  fails(run({ base: '1.2.0', head: '2.0.0-rc.1', milestone: { title: 'v2.0.0-rc.1', open: 1, closed: 0 } }), /milestone v2\.0\.0/);
});

test('2.0.0 from a 2.0.0-rc.3 merge base after v1.9.0: under (a) not a patch', () => {
  fails(run({ base: '2.0.0-rc.3', head: '2.0.0', milestone: { title: 'v2.0.0', open: 1, closed: 0 }, tags: [tag('v1.9.0', 40), tag('v2.0.0-rc.3', 2)] }), /\(a\).*patch/);
});

test('2.0.0 from a 2.0.0-rc.3 merge base after v1.9.0: under (b) 6 days after the last minor fails', () => {
  fails(run({ base: '2.0.0-rc.3', head: '2.0.0', reason: '(b)', milestone: { title: 'v2.0.0', open: 1, closed: 6 }, tags: [tag('v1.8.0', 90), tag('v1.9.0', 6), tag('v2.0.0-rc.3', 2)] }), /7 days.*v1\.9\.0/);
});

// Inputs.

test('a custom version-path and a tag-prefix such as mcp-', () => {
  const content = (v) => JSON.stringify({ packages: { 'mcp-server': { version: v } } });
  const opts = { file: 'packages/mcp server/manifest.json', path: '.packages["mcp-server"].version', prefix: 'mcp-', content };
  const r = passes(run({ ...opts, milestone: { title: 'mcp-v1.2.1', open: 1, closed: 0 }, tags: [tag('mcp-v1.2.0', 40), tag('v1.5.0', 1)] }));
  assert.match(r.summary, /mcp-v1\.2\.1/);
  assert.ok(r.endpoints.some((e) => e === `repos/${REPO}/contents/packages/mcp%20server/manifest.json?ref=${HEAD_SHA}`), r.endpoints.join('\n'));
  assert.ok(r.endpoints.some((e) => e.startsWith(`repos/${REPO}/git/matching-refs/tags/mcp-v?`)));
  fails(run({ ...opts, milestone: { title: 'v1.2.1', open: 1, closed: 0 }, tags: [tag('mcp-v1.2.0', 40)] }), /milestone mcp-v1\.2\.1/);
  // v1.2.0 without the prefix is another package's tag: it does not make 1.2.1 a patch.
  fails(run({ ...opts, milestone: { title: 'mcp-v1.2.1', open: 1, closed: 0 }, tags: [tag('v1.2.0', 40)] }), /\(a\).*patch/);
});

test('a version-path that points at nothing fails', () => {
  fails(run({ path: '.nope' }), /not a SemVer version/i);
});

test('more than 100 tags are read page by page', () => {
  const many = Array.from({ length: 150 }, (_, i) => tag(`v0.${i}.0`, 400));
  const r = passes(run({ reason: '(c)', tags: [...many, tag('v1.2.0', 31)] }));
  assert.ok(r.endpoints.some((e) => e.endsWith('page=2')));
});

// API failures.

test('a failed API call fails the job with one error and never shows gh output', () => {
  fails(run({ extra: { [`repos/${REPO}/pulls/${PR}`]: [500, ''] } }), /HTTP 500/);
  fails(run({ extra: { [`repos/${REPO}/compare/${BASE_SHA}...${HEAD_SHA}`]: [403, ''] } }), /HTTP 403/);
  fails(run({ extra: { [`repos/${REPO}/contents/package.json?ref=${MERGE_BASE}`]: [500, ''] } }), /HTTP 500/);
});

test('outside a pull request it passes at once', () => {
  const r = passes(run({ number: '' }));
  assert.equal(r.calls.length, 0);
});

// The workflow around the script.

test('no expression or env line of the job reads the body or the title', () => {
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*\.(?:body|title)\b[^}]*\}\}/, 'no ${{ … .body }} or ${{ … .title }}');
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*(?:toJSON|\[\s*['"](?:body|title)['"]\s*\])[^}]*\}\}/i, 'no toJSON or bracket form');
  assert.doesNotMatch(WORKFLOW, /\$\{\{[^}]*\.milestone\b[^}]*\}\}/, 'not the milestone snapshot of the event either');
  const env = WORKFLOW.match(/\n {4}env:\n((?: {6}.*\n)+)/)[1].split('\n').filter(Boolean).map((l) => l.trim().split(':')[0]);
  assert.deepEqual(env, ['GH_TOKEN', 'REPO', 'PR', 'VERSION_FILE', 'VERSION_PATH', 'TAG_PREFIX']);
  assert.doesNotMatch(SCRIPT, /GITHUB_EVENT_PATH/, 'not from the event file either');
});

test('gh output is never shown: every gh call sends stdout and stderr to a file', () => {
  const calls = SCRIPT.split('\n').filter((l) => /\bgh api\b/.test(l));
  assert.ok(calls.length >= 1, calls.join('\n'));
  for (const l of calls) assert.match(l, /gh api -i .*> "\$[\w{}]+[^"]*" 2> "\$[\w{}]+[^"]*"/, l);
});

test('only the clock step reads the clock; the check reads NOW', () => {
  // date as a command (at the start, after ; & | ( or in $( )) always converts a given time with -d.
  const commands = SCRIPT.split('\n').filter((x) => !/^\s*#/.test(x) && /(?:^|[;&|(]\s*|\$\()date\b/.test(x.trim()));
  assert.ok(commands.length > 0);
  for (const l of commands) assert.match(l, /\$\(date -u -d /, l);
  assert.doesNotMatch(SCRIPT, /EPOCHSECONDS|EPOCHREALTIME|%\(|\bSECONDS\b/, 'no other clock in bash');
  assert.match(SCRIPT, /\$NOW\b/);
  assert.match(stepScript(WORKFLOW, 'clock'), /date -u/);
  assert.match(WORKFLOW, /\n {10}NOW: \$\{\{ steps\.clock\.outputs\.now \}\}\n/);
});

test('no checkout, the job name, and the narrowest permissions', () => {
  assert.doesNotMatch(WORKFLOW, /actions\/checkout|\buses:/);
  assert.match(WORKFLOW, /\n {4}name: Release reason\n/);
  assert.match(WORKFLOW, /\n {4}permissions:\n {6}contents: read\n {6}issues: read\n {6}pull-requests: read\n/);
  assert.match(WORKFLOW, /\npermissions: \{\}\n/);
  for (const input of ['version-file', 'version-path', 'tag-prefix', 'runner']) assert.match(WORKFLOW, new RegExp(`\\n {6}${input}:\\n`));
  assert.match(WORKFLOW, /\n {6}version-file:\n(?: {8}.*\n)* {8}required: true\n/);
  assert.match(WORKFLOW, /\n {6}version-path:\n(?: {8}.*\n)* {8}default: '\.version'\n/);
  assert.match(WORKFLOW, /\n {6}tag-prefix:\n(?: {8}.*\n)* {8}default: ''\n/);
});
