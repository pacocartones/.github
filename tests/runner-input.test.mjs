// The runner input of verify.yml, commit-policy.yml, not-blocked.yml, ai-footer-strip.yml, release-reason.yml, pr-description.yml
// and ai-trailer-alert.yml:
//   (a) each declares `runner` (type string) with the default '"ubuntu-latest"', which parses as JSON;
//   (b) each job's runs-on is exactly the guarded expression, so a public repository and any
//       pull_request_target run always get ubuntu-latest whatever the input says;
//   (c) every run step uses bash, through job defaults or its own shell (a Windows runner defaults to PowerShell);
//   (d) the example values in the README parse as JSON;
//   (e) no caller workflow here (all public) passes `runner`, and none of the seven is triggered by,
//       or documented for, pull_request_target.
// Plain line parsing, like workflow-policy.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, '.github/workflows');
const read = (name) => readFileSync(join(DIR, name), 'utf8').replace(/\r\n/g, '\n');
const WITH_RUNNER = ['verify.yml', 'commit-policy.yml', 'not-blocked.yml', 'ai-footer-strip.yml', 'release-reason.yml', 'pr-description.yml', 'ai-trailer-alert.yml'];
const RUNS_ON = "${{ github.event.repository.private && github.event_name != 'pull_request_target' && fromJSON(inputs.runner) || 'ubuntu-latest' }}";
const README = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
const indent = (line) => line.match(/^ */)[0].length;

/** The lines of the block under the line at `at`: everything indented deeper than it. */
function block(lines, at) {
  const out = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || indent(lines[i]) > indent(lines[at])); i++) out.push(lines[i]);
  return out;
}

/** The `runner` input under on.workflow_call.inputs as { key: value }, or null. */
function runnerInput(lines) {
  const call = lines.findIndex((l) => /^ {2}workflow_call:\s*$/.test(l));
  if (call < 0) return null;
  const body = block(lines, call);
  const inputs = body.findIndex((l) => /^ {4}inputs:\s*$/.test(l));
  if (inputs < 0) return null;
  const inBody = block(body, inputs);
  const at = inBody.findIndex((l) => /^ {6}runner:\s*$/.test(l));
  if (at < 0) return null;
  const fields = {};
  for (const l of block(inBody, at)) {
    const m = l.match(/^ {8}([\w-]+):\s*(.*)$/);
    if (m) fields[m[1]] = m[2];
  }
  return fields;
}

/** Every job under `jobs:` as { name, lines }. */
function jobs(lines) {
  const at = lines.findIndex((l) => /^jobs:/.test(l));
  return block(lines, at).map((l, i, all) => ({ l, i, all })).filter(({ l }) => /^ {2}[\w-]+:\s*$/.test(l))
    .map(({ l, i, all }) => ({ name: l.trim().slice(0, -1), lines: block(all, i) }));
}

/** The steps of a job (lines at indentation 4 under it) as line arrays, from each `      - ` to the next. */
function steps(jobLines) {
  const out = [];
  for (const l of jobLines) {
    if (/^ {6}- /.test(l)) out.push([l]);
    else if (out.length && (l.trim() === '' || indent(l) > 6)) out[out.length - 1].push(l);
    else if (indent(l) <= 4 && l.trim()) { if (out.length) out.push(null); }
  }
  return out.filter(Boolean);
}

/** A YAML scalar as written here: single-quoted, double-quoted or plain. */
function scalar(v) {
  if (v.startsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"')) return JSON.parse(v);
  return v;
}

for (const name of WITH_RUNNER) {
  const lines = read(name).split('\n');

  test(`${name}: declares the runner input, a string defaulting to the JSON "ubuntu-latest"`, () => {
    const input = runnerInput(lines);
    assert.ok(input, 'on.workflow_call.inputs.runner exists');
    assert.equal(input.type, 'string');
    assert.equal(input.default, `'"ubuntu-latest"'`);
    assert.equal(JSON.parse(scalar(input.default)), 'ubuntu-latest');
    const description = scalar(input.description || '');
    assert.match(description, /JSON value for runs-on/);
    assert.match(description, /"ubuntu-latest"/);
    assert.match(description, /\["self-hosted","windows"\]/);
  });

  test(`${name}: every job runs on the guarded runs-on expression`, () => {
    const all = jobs(lines);
    assert.ok(all.length > 0);
    for (const job of all) {
      const runsOn = job.lines.filter((l) => /^ {4}runs-on:/.test(l));
      assert.deepEqual(runsOn, [`    runs-on: ${RUNS_ON}`], `${name}: ${job.name}`);
    }
  });

  test(`${name}: every run step uses bash, through job defaults or its own shell`, () => {
    for (const job of jobs(lines)) {
      const d = job.lines.findIndex((l) => /^ {4}defaults:\s*$/.test(l));
      const defaultsBash = d >= 0 && block(job.lines, d).some((l) => /^ {8}shell:\s*bash\s*$/.test(l));
      const runs = steps(job.lines).filter((s) => s.some((l) => /^ {6}- run:|^ {8}run:/.test(l)));
      assert.ok(runs.length > 0, `${name}: ${job.name} has run steps`);
      for (const s of runs) {
        const shell = s.find((l) => /^ {6}- shell:|^ {8}shell:/.test(l));
        if (shell) assert.match(shell, /shell:\s*bash\s*$/, `${name}: ${job.name}: ${s[0].trim()}`);
        else assert.ok(defaultsBash, `${name}: ${job.name}: ${s[0].trim()} runs without bash`);
      }
    }
  });

  test(`${name}: is neither triggered by nor documented for pull_request_target`, () => {
    const text = read(name).replace(RUNS_ON, '');
    assert.doesNotMatch(text, /pull_request_target/);
  });
}

test('the step parser of the bash rule splits steps and sees a missing shell', () => {
  const sample = ['jobs:', '  a:', '    runs-on: x', '    steps:', '      - name: A', '        shell: bash', '        run: echo', '      - run: echo', '    env:', '      X: 1'];
  const job = jobs(sample)[0];
  assert.equal(job.name, 'a');
  const s = steps(job.lines);
  assert.equal(s.length, 2);
  assert.ok(s[0].some((l) => /shell: bash/.test(l)));
  assert.ok(!s[1].some((l) => /shell:/.test(l)));
});

test('the README documents the input with the caller line and two values that parse as JSON', () => {
  assert.ok(README.includes("runner: ${{ vars.CI_RUNNER || '\"ubuntu-latest\"' }}"), 'the caller line');
  assert.ok(README.includes(RUNS_ON), 'the runs-on expression');
  const string = README.match(/a JSON string: `([^`]+)`/);
  const array = README.match(/a JSON array of labels: `([^`]+)`/);
  assert.ok(string && array, 'both example values are in the README');
  assert.equal(JSON.parse(string[1]), 'ubuntu-latest');
  assert.deepEqual(JSON.parse(array[1]), ['self-hosted', 'windows']);
});

test('no README example triggers a workflow on pull_request_target', () => {
  const blocks = [...README.matchAll(/```ya?ml\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length > 0);
  for (const b of blocks) assert.doesNotMatch(b, /^\s*pull_request_target\s*:/m);
});

test('no caller workflow in this repository passes a runner input (they are all public callers)', () => {
  const callers = readdirSync(DIR).filter((n) => n === 'ci.yml' || /-caller\.ya?ml$/.test(n));
  assert.ok(callers.includes('ci.yml') && callers.length >= 3, `callers found: ${callers.join(', ')}`);
  for (const name of callers) {
    const lines = read(name).split('\n');
    for (const job of jobs(lines)) {
      const w = job.lines.findIndex((l) => /^ {4}with:\s*$/.test(l));
      const passed = w >= 0 ? block(job.lines, w).filter((l) => /^ {6}runner:/.test(l)) : [];
      assert.deepEqual(passed, [], `${name}: ${job.name} passes runner`);
    }
    assert.doesNotMatch(read(name), /^\s*runner:/m, `${name}: no runner key anywhere`);
  }
});
