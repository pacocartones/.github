// The script inside .github/workflows/labels-sync.yml, run as written there with the
// workflow's default inputs. A fake `gh` on PATH records every call instead of sending it,
// lists the labels the repository "has" and answers `gh issue list` / `gh pr list --label` from a table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOW = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/labels-sync.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

/** The `run: |` block of the workflow's only run step, dedented. */
function syncScript(text) {
  const lines = text.split('\n');
  const run = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  assert.ok(run > 0, 'labels-sync.yml has a run block');
  const body = [];
  const base = lines[run].match(/^ */)[0].length;
  for (let i = run + 1; i < lines.length && (lines[i].trim() === '' || lines[i].match(/^ */)[0].length > base); i++) body.push(lines[i]);
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return body.map((l) => l.slice(cut)).join('\n');
}

/** The default of one workflow_call input. */
function inputDefault(name) {
  const m = WORKFLOW.match(new RegExp(`\\n {6}${name}:\\n(?: {8}.*\\n)*? {8}default: (.*)\\n`));
  assert.ok(m, `input ${name} has a default`);
  return m[1].trim().replace(/^'(.*)'$/, '$1');
}

const SCRIPT = syncScript(WORKFLOW);

// The fake gh appends one line per call (arguments joined by ' | ') to $FAKE_DIR/calls.
// `gh label list` prints $FAKE_DIR/existing. `gh issue list` and `gh pr list` look the --label value
// up in $FAKE_DIR/use (name<TAB>issues<TAB>prs; each a count, or fail to fail that call) and print the
// count, 0 if absent. `gh api` fails, so a search for a label's use would show up as a failed check.
const FAKE_GH = [
  '#!/usr/bin/env bash',
  'set -u',
  '(IFS="|"; printf "%s\\n" "$*") | sed "s/|/ | /g" >> "$FAKE_DIR/calls"',
  'if [ "$1 $2" = "label list" ]; then cat "$FAKE_DIR/existing"; exit 0; fi',
  'if [ "$2" = list ] && { [ "$1" = issue ] || [ "$1" = pr ]; }; then',
  '  col=2; [ "$1" = pr ] && col=3',
  '  label=""; while [ $# -gt 0 ]; do [ "$1" = --label ] && label="$2"; shift; done',
  '  hit="$(awk -F"\\t" -v n="$label" -v c="$col" \'$1 == n { print $c }\' "$FAKE_DIR/use")"',
  '  [ "$hit" = fail ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }',
  '  echo "${hit:-0}"; exit 0',
  'fi',
  'if [ "$1" = api ]; then echo "no gh api call expected" >&2; exit 1; fi',
  'exit 0',
  '',
].join('\n');

/** Run the script in a throwaway repository. `files` maps paths to contents. */
function run({ files = {}, existing = [], use = {}, prune = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'labels-sync-'));
  try {
    const bin = join(dir, 'bin');
    const repo = join(dir, 'repo');
    mkdirSync(bin);
    mkdirSync(join(repo, '.github'), { recursive: true });
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
    writeFileSync(join(dir, 'calls'), '');
    writeFileSync(join(dir, 'existing'), existing.map((l) => `${l}\n`).join(''));
    writeFileSync(join(dir, 'use'), Object.entries(use).map(([n, [issues, prs]]) => `${n}\t${issues}\t${prs}\n`).join(''));
    const script = join(dir, 'sync.sh');
    writeFileSync(script, SCRIPT);
    const res = spawnSync('bash', [script], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_DIR: dir,
        GH_TOKEN: 'unused',
        GH_REPO: 'pacocartones/repo',
        LABELS_FILE: inputDefault('labels-file'),
        EXTRA_LABELS_FILE: inputDefault('extra-labels-file'),
        PRUNE: String(prune),
      },
    });
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
    return { code: res.status, out: res.stdout + res.stderr, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MAIN = '# name\tcolor\tdescription\nneeds info\tfbca04\tWaiting for more information\n\nagent-assisted\tededed\tDrafted by an AI agent session\n';
const EXTRA = '# operational labels of this repository\narea:docs\t0e8a16\tDocumentation\nmerge-queue\tc5def5\t\n';
const creates = (calls) => calls.filter((c) => c.startsWith('label | create'));
const deletes = (calls) => calls.filter((c) => c.startsWith('label | delete'));
const checks = (calls) => calls.filter((c) => / \| list \| --label /.test(c));

test('the inputs default to the shared file, the extra file and no prune', () => {
  assert.equal(inputDefault('labels-file'), '.github/labels.tsv');
  assert.equal(inputDefault('extra-labels-file'), '.github/labels.extra.tsv');
  assert.equal(inputDefault('prune'), 'false');
});

test('(a) the main file alone: its labels are created, nothing is deleted', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(creates(r.calls), [
    'label | create | needs info | --color | fbca04 | --description | Waiting for more information | --force',
    'label | create | agent-assisted | --color | ededed | --description | Drafted by an AI agent session | --force',
  ]);
  assert.deepEqual(deletes(r.calls), []);
});

test('a missing main file fails before any gh call', () => {
  const r = run();
  assert.equal(r.code, 1);
  assert.match(r.out, /::error title=Labels file::\.github\/labels\.tsv not found/);
  assert.deepEqual(r.calls, []);
});

test('(b) with an extra file, the labels of both files are created', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': EXTRA } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(creates(r.calls).map((c) => c.split(' | ')[2]), ['needs info', 'agent-assisted', 'area:docs', 'merge-queue']);
  assert.ok(r.calls.includes('label | create | merge-queue | --color | c5def5 | --description |  | --force'), r.calls.join('\n'));
});

test('(c) an extra file that is missing is fine', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN } });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /::error/);
  assert.match(r.out, /No extra labels file \.github\/labels\.extra\.tsv/);
});

test('(d) a name in both files, compared case-insensitively, fails before any gh label create', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': `${EXTRA}Needs Info\tfbca04\tAgain\n` } });
  assert.equal(r.code, 1);
  assert.match(r.out, /::error title=Duplicate label::'Needs Info' in \.github\/labels\.extra\.tsv is already declared in \.github\/labels\.tsv/);
  assert.deepEqual(r.calls, []);
});

test('(d) a name twice in one file also fails before any gh call', () => {
  const r = run({ files: { '.github/labels.tsv': `${MAIN}agent-assisted\tededed\tAgain\n` } });
  assert.equal(r.code, 1);
  assert.match(r.out, /::error title=Duplicate label::'agent-assisted' in \.github\/labels\.tsv/);
  assert.deepEqual(r.calls, []);
});

test('a bad colour in the extra file is reported like one in the main file, and blocks prune', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': 'area:ci\t#123456\tCI\n' }, existing: ['stale'], prune: true });
  assert.equal(r.code, 1);
  assert.match(r.out, /::error title=Label color::'area:ci' in \.github\/labels\.extra\.tsv has color '#123456'/);
  assert.equal(creates(r.calls).length, 2);
  assert.deepEqual(deletes(r.calls), []);
  assert.deepEqual(checks(r.calls), [], 'no use check when prune is skipped');
  assert.ok(!r.calls.some((c) => c.startsWith('label | list')), 'no label list when prune is skipped');
});

test('(e) prune deletes only unused labels outside both files, checking issues and pull requests by listing them', () => {
  const r = run({
    files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': EXTRA },
    existing: ['needs info', 'Agent-Assisted', 'area:docs', 'merge-queue', 'unused', 'on-issue', 'on-pr', 'on-both', 'issues-fail', 'prs-fail'],
    use: {
      'on-issue': [1, 0], 'on-pr': [0, 1], 'on-both': [1, 1], 'issues-fail': ['fail', 0], 'prs-fail': [0, 'fail'],
      'area:docs': [1, 1], 'merge-queue': [0, 0],
    },
    prune: true,
  });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(deletes(r.calls), ['label | delete | unused | --yes']);
  assert.match(r.out, /::warning title=Label kept::'on-issue' is in neither labels file but an issue carries it; kept/);
  assert.match(r.out, /::warning title=Label kept::'on-pr' is in neither labels file but a pull request carries it; kept/);
  assert.match(r.out, /::warning title=Label kept::'on-both' is in neither labels file but an issue and a pull request carry it; kept/);
  assert.match(r.out, /::warning title=Label kept::'issues-fail' is in neither labels file and the check for its use failed/);
  assert.match(r.out, /::warning title=Label kept::'prs-fail' is in neither labels file and the check for its use failed/);
  assert.ok(!r.calls.some((c) => c.startsWith('api')), 'no search API call');
  // Each label outside both files is checked with both lists; labels of either file never are.
  const expected = ['unused', 'on-issue', 'on-pr', 'on-both', 'issues-fail', 'prs-fail'].flatMap((l) => [
    `issue | list | --label | ${l} | --state | all | --limit | 1 | --json | number | --jq | length`,
    `pr | list | --label | ${l} | --state | all | --limit | 1 | --json | number | --jq | length`,
  ]);
  assert.deepEqual(checks(r.calls), expected);
});

test('prune deletes a label only when both lists succeed and are empty', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing: ['empty'], use: { empty: [0, 0] }, prune: true });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(deletes(r.calls), ['label | delete | empty | --yes']);
  assert.doesNotMatch(r.out, /::warning/);
});

test('prune is skipped with a warning when gh label list returns its limit of 1000 labels', () => {
  const existing = Array.from({ length: 1000 }, (_, i) => `stale-${i}`);
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing, prune: true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /::warning title=Prune skipped::gh label list returned 1000 labels, its limit of 1000, .*pruning may be incomplete; prune skipped\./);
  assert.deepEqual(deletes(r.calls), []);
  assert.deepEqual(checks(r.calls), []);
  assert.ok(r.calls.includes('label | list | --limit | 1000 | --json | name | --jq | .[].name'), r.calls.join('\n'));
});

test('prune still runs with 999 labels', () => {
  // 997 of them are declared in the extra file, so only the two left over are checked.
  const declared = Array.from({ length: 997 }, (_, i) => `kept-${i}`);
  const extra = declared.map((n) => `${n}\tededed\t\n`).join('');
  const r = run({ files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': extra }, existing: [...declared, 'stale', 'used'], use: { used: [0, 1] }, prune: true });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Prune skipped/);
  assert.deepEqual(deletes(r.calls), ['label | delete | stale | --yes']);
  assert.equal(checks(r.calls).length, 4);
});

test('without prune, labels outside the files are neither checked nor deleted', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing: ['unused'] });
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.calls.some((c) => c.startsWith('api') || c.startsWith('label | list') || c.startsWith('label | delete')), r.calls.join('\n'));
  assert.deepEqual(checks(r.calls), []);
});
