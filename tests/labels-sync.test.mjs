// The script inside .github/workflows/labels-sync.yml, run as written there with the
// workflow's default inputs. A fake `gh` on PATH records every call instead of sending it,
// lists the labels the repository "has" and answers the `gh api graphql` query for a label's use from a table.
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
// `gh label list` prints $FAKE_DIR/existing. `gh api graphql` appends its argument count and the
// value of its label variable to $FAKE_DIR/vars, looks that value up in $FAKE_DIR/use
// (name<TAB>issues<TAB>prs<TAB>mode; each count a number, null, or fail to fail the call; 0 and 0
// if the label is absent) and prints the answer as JSON. The mode shapes it: errors adds a GraphQL
// "errors" array (still exiting 0, so the script must read the body), nolabel answers label: null,
// othername answers another label's name. `gh issue list` and `gh pr list` fail: they go through
// the search API, so a use check through them would show up as a failed check.
const FAKE_GH = [
  '#!/usr/bin/env bash',
  'set -u',
  '(IFS="|"; printf "%s\\n" "$*") | sed "s/|/ | /g" >> "$FAKE_DIR/calls"',
  'if [ "$1 $2" = "label list" ]; then cat "$FAKE_DIR/existing"; exit 0; fi',
  'if [ "$2" = list ] && { [ "$1" = issue ] || [ "$1" = pr ]; }; then echo "no list call expected" >&2; exit 1; fi',
  'if [ "$1 $2" = "api graphql" ]; then',
  '  argc=$#; label=""; for arg in "$@"; do case "$arg" in label=*) label="${arg#label=}" ;; esac; done',
  '  printf "%s\\t%s\\n" "$argc" "$label" >> "$FAKE_DIR/vars"',
  '  row="$(awk -F"\\t" -v n="$label" \'$1 == n { print $2 "\\t" $3 "\\t" $4; exit }\' "$FAKE_DIR/use")"',
  '  IFS=$\'\\t\' read -r issues prs mode <<< "$row"',
  '  issues="${issues:-0}"; prs="${prs:-0}"',
  '  { [ "$issues" = fail ] || [ "$prs" = fail ]; } && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }',
  '  name="$label"; [ "$mode" = othername ] && name="other-$label"',
  '  jq -cn --arg name "$name" --argjson i "$issues" --argjson p "$prs" --arg mode "$mode" \'',
  '    {data: {repository: {label: (if $mode == "nolabel" then null else {name: $name, issues: {totalCount: $i}, pullRequests: {totalCount: $p}} end)}}}',
  '    + (if $mode == "errors" then {errors: [{type: "FORBIDDEN", message: "Resource not accessible by integration"}]} else {} end)\'',
  '  exit 0',
  'fi',
  'if [ "$1" = api ]; then echo "no other gh api call expected" >&2; exit 1; fi',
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
    writeFileSync(join(dir, 'vars'), '');
    writeFileSync(join(dir, 'existing'), existing.map((l) => `${l}\n`).join(''));
    writeFileSync(join(dir, 'use'), Object.entries(use).map(([n, [issues, prs, mode = '']]) => `${n}\t${issues}\t${prs}\t${mode}\n`).join(''));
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
        GITHUB_REPOSITORY: 'pacocartones/repo',
        LABELS_FILE: inputDefault('labels-file'),
        EXTRA_LABELS_FILE: inputDefault('extra-labels-file'),
        PRUNE: String(prune),
      },
    });
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
    const vars = readFileSync(join(dir, 'vars'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
    return { code: res.status, out: res.stdout + res.stderr, calls, vars };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MAIN = '# name\tcolor\tdescription\nneeds info\tfbca04\tWaiting for more information\n\nagent-assisted\tededed\tDrafted by an AI agent session\n';
const EXTRA = '# operational labels of this repository\narea:docs\t0e8a16\tDocumentation\nmerge-queue\tc5def5\t\n';
const creates = (calls) => calls.filter((c) => c.startsWith('label | create'));
const deletes = (calls) => calls.filter((c) => c.startsWith('label | delete'));
const checks = (calls) => calls.filter((c) => c.startsWith('api | graphql') || / \| list \| --label /.test(c));
const QUERY = 'query($owner:String!,$name:String!,$label:String!){repository(owner:$owner,name:$name){label(name:$label){name issues{totalCount} pullRequests{totalCount}}}}';
const useCheck = (label) => `api | graphql | -f | query=${QUERY} | -f | owner=pacocartones | -f | name=repo | -f | label=${label}`;

// The job's permissions, exactly: dropping one fails here. contents: read for the checkout,
// issues: write to create, update and delete labels, pull-requests: read for the prune use check
// (pullRequests.totalCount; without it the query is refused and no label is ever pruned).
// The README states the same list and grants it in the caller example, since a called workflow
// cannot have more permissions than its caller.
const PERMISSIONS = ['contents: read', 'issues: write', 'pull-requests: read'];

test('job sync asks for exactly contents: read, issues: write and pull-requests: read', () => {
  const lines = WORKFLOW.split('\n');
  assert.ok(lines.includes('permissions: {}'), 'nothing at the top');
  const job = lines.indexOf('  sync:');
  assert.ok(job > 0, 'job sync exists');
  const at = lines.findIndex((l, i) => i > job && l === '    permissions:');
  assert.ok(at > job, 'job sync declares permissions');
  const granted = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || /^ {6}/.test(lines[i])); i++) {
    const l = lines[i].replace(/\s+#.*$/, '').trim();
    if (l && !l.startsWith('#')) granted.push(l);
  }
  assert.deepEqual(granted.sort(), [...PERMISSIONS].sort());
  const readme = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../README.md'), 'utf8').replace(/\r\n/g, '\n');
  const section = readme.slice(readme.indexOf('### labels-sync'), readme.indexOf('### ai-footer-strip'));
  assert.ok(section.includes(`Permissions: ${PERMISSIONS.map((p) => `\`${p}\``).join(', ')}.`), 'the README Permissions line');
  assert.ok(section.includes(`    permissions:\n${PERMISSIONS.map((p) => `      ${p}\n`).join('')}    uses: pacocartones/.github/.github/workflows/labels-sync.yml@`), 'the README caller example grants them');
});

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

test('(e) prune deletes only unused labels outside both files, checking issues and pull requests with one GraphQL query', () => {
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
  assert.ok(!r.calls.some((c) => / \| list \| --label /.test(c)), 'no gh issue list / gh pr list (search API) call');
  // Each label outside both files is checked with one GraphQL query; labels of either file never are.
  const expected = ['unused', 'on-issue', 'on-pr', 'on-both', 'issues-fail', 'prs-fail'].map(useCheck);
  assert.deepEqual(checks(r.calls), expected);
});

test('prune deletes a label only when the query succeeds and both counts are 0', () => {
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
  assert.equal(checks(r.calls).length, 2);
});

test('without prune, labels outside the files are neither checked nor deleted', () => {
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing: ['unused'] });
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.calls.some((c) => c.startsWith('api') || c.startsWith('label | list') || c.startsWith('label | delete')), r.calls.join('\n'));
  assert.deepEqual(checks(r.calls), []);
});

const UNKNOWN = (l) => new RegExp(`::warning title=Label kept::'${l}' is in neither labels file and the check for its use failed \\(use unknown\\); kept\\.`);

for (const [what, use] of [
  ['the GraphQL call exits non-zero', [0, 'fail']],
  ['the answer has "errors"', [0, 0, 'errors']],
  ['the label is null', [0, 0, 'nolabel']],
  ['the issues count is null', ['null', 0]],
  ['the pull requests count is null', [0, 'null']],
  ['the answer names another label', [0, 0, 'othername']],
]) {
  test(`prune keeps a label with a "use unknown" warning when ${what}`, () => {
    const r = run({ files: { '.github/labels.tsv': MAIN }, existing: ['stale'], use: { stale: use }, prune: true });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(deletes(r.calls), []);
    assert.match(r.out, UNKNOWN('stale'));
    assert.deepEqual(checks(r.calls), [useCheck('stale')]);
  });
}

test('a label name with a double quote, a space and a dollar sign reaches the query as one variable, and is deleted when unused', () => {
  const label = 'say "hi" $HOME';
  const r = run({ files: { '.github/labels.tsv': MAIN }, existing: [label], prune: true });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.vars, [['10', label]], 'gh api graphql gets 10 arguments, the label as one -f value');
  assert.deepEqual(checks(r.calls), [useCheck(label)], 'the query text itself never contains the label');
  assert.deepEqual(deletes(r.calls), [`label | delete | ${label} | --yes`]);
  assert.doesNotMatch(r.out, /::warning/);
});
