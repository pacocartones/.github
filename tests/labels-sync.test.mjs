// The script inside .github/workflows/labels-sync.yml, run as written there with the
// workflow's default inputs. A fake `gh` on PATH records every call instead of sending it,
// lists the labels the repository "has" and answers the label search from a table.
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
// `gh label list` prints $FAKE_DIR/existing; `gh api ... search/issues` looks the label up in
// $FAKE_DIR/counts (name<TAB>count, or name<TAB>fail to fail the call) and prints its count, 0 if absent.
const FAKE_GH = [
  '#!/usr/bin/env bash',
  'set -u',
  '(IFS="|"; printf "%s\\n" "$*") | sed "s/|/ | /g" >> "$FAKE_DIR/calls"',
  'if [ "$1 $2" = "label list" ]; then cat "$FAKE_DIR/existing"; exit 0; fi',
  'if [ "$1" = api ]; then',
  '  case " $* " in *" -X GET "*) ;; *) echo "search must be a GET" >&2; exit 1 ;; esac',
  '  q=""; while [ $# -gt 0 ]; do [ "$1" = -f ] && q="$2"; shift; done',
  '  label="${q#*label:\\"}"; label="${label%\\"}"',
  '  hit="$(awk -F"\\t" -v n="$label" \'$1 == n { print $2 }\' "$FAKE_DIR/counts")"',
  '  [ "$hit" = fail ] && { echo "HTTP 403: rate limited" >&2; exit 1; }',
  '  echo "${hit:-0}"; exit 0',
  'fi',
  'exit 0',
  '',
].join('\n');

/** Run the script in a throwaway repository. `files` maps paths to contents. */
function run({ files = {}, existing = [], counts = {}, prune = false } = {}) {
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
    writeFileSync(join(dir, 'counts'), Object.entries(counts).map(([n, c]) => `${n}\t${c}\n`).join(''));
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
  assert.ok(!r.calls.some((c) => c.startsWith('api')), 'no search when prune is skipped');
});

test('(e) prune deletes only unused labels outside both files', () => {
  const r = run({
    files: { '.github/labels.tsv': MAIN, '.github/labels.extra.tsv': EXTRA },
    existing: ['needs info', 'Agent-Assisted', 'area:docs', 'merge-queue', 'unused', 'used', 'unknown'],
    counts: { used: 3, unknown: 'fail', 'area:docs': 9, 'merge-queue': 0 },
    prune: true,
  });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(deletes(r.calls), ['label | delete | unused | --yes']);
  assert.match(r.out, /::warning title=Label kept::'used' is in neither labels file but 3 issues or pull requests carry it; kept/);
  assert.match(r.out, /::warning title=Label kept::'unknown' is in neither labels file and the search for its use failed/);
  // Labels of either file are never searched for, so never deleted, used or not.
  const searched = r.calls.filter((c) => c.startsWith('api')).map((c) => c.split(' | ').at(-3));
  assert.deepEqual(searched, ['q=repo:pacocartones/repo label:"unused"', 'q=repo:pacocartones/repo label:"used"', 'q=repo:pacocartones/repo label:"unknown"']);
});

test('without prune, labels outside the files are neither searched for nor deleted', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing: ['unused'] });
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.calls.some((c) => c.startsWith('api') || c.startsWith('label | list') || c.startsWith('label | delete')), r.calls.join('\n'));
});
