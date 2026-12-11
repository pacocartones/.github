// Rules for every workflow in .github/workflows, including the next one added, so a new
// workflow cannot quietly drop a rule the others follow. Ported from free-llm-api-hub's
// scripts/workflow-policy.test.mjs:
//   1. every action is pinned by a full commit SHA, with the version as a comment;
//   2. every workflow sets `permissions: {}` at the top, and every job declares its own permissions;
//   3. every actions/checkout step sets `persist-credentials: false`;
//   4. no workflow uses `pull_request_target` or `workflow_run`;
//   5. text an outsider controls (pull request or issue title and body, comment body, branch name)
//      never appears inside a `run:` script; it goes through `env:`;
//   6. the reusable workflows (REUSABLE below) are `workflow_call` only and require no secrets;
//   7. every runs-on that mentions inputs.runner is exactly the guarded expression of
//      runner-input.test.mjs, so a public repository or a pull_request_target run always gets ubuntu-latest;
//   8. no expression (`${{ }}` anywhere, or an `if:` value) holds the body of an event: not even in
//      `env:`, because the Actions log prints a step's environment and a public log keeps the text
//      after it is edited. Titles and branch names go through `env:`; a body is read inside the step
//      (with `gh api` into a file). See the rule for what it catches and what it does not;
//   9. an e-mail address in the default of a reusable workflow's input is a GitHub noreply address
//      (@users.noreply.github.com): the defaults reach every caller, so they never carry a personal address.
// Plain line parsing, no YAML dependency: the workflows here are written in one consistent block style.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, '.github/workflows');
const WORKFLOWS = readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n)).sort()
  .map((name) => ({ name, lines: readFileSync(join(DIR, name), 'utf8').replace(/\r\n/g, '\n').split('\n') }));
// The guarded runs-on expression, written once in runner-input.test.mjs (as `const RUNS_ON = "..."`).
const RUNS_ON = (() => {
  const m = readFileSync(join(ROOT, 'tests/runner-input.test.mjs'), 'utf8').match(/^const RUNS_ON = "([^"\n]+)";$/m);
  assert.ok(m, 'tests/runner-input.test.mjs defines const RUNS_ON = "...";');
  return m[1];
})();
const REUSABLE = ['ai-footer-strip.yml', 'ai-trailer-alert.yml', 'codeql.yml', 'commit-policy.yml', 'labels-sync.yml', 'not-blocked.yml', 'pr-description.yml', 'release-reason.yml', 'scorecard-analysis.yml', 'verify.yml'];

const indent = (line) => line.match(/^ */)[0].length;
const code = (line) => line.replace(/\s+#.*$/, '');

/** Every step as { start, lines }: from its `- ` line to the next line at the same or a lower indentation. */
function steps(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(/^( *)- (?:uses|name|run|id|if|env|with|shell|working-directory|timeout-minutes|continue-on-error):/);
    if (!m) return;
    const base = m[1].length;
    let end = i + 1;
    while (end < lines.length && (lines[end].trim() === '' || indent(lines[end]) > base)) end++;
    out.push({ start: i, lines: lines.slice(i, end) });
  });
  return out;
}

/** The line numbers (0-based) that belong to a `run:` script, the `run:` line included. */
function runLines(lines) {
  const inRun = new Set();
  lines.forEach((line, i) => {
    const m = line.match(/^( *)(?:- )?run:(.*)$/);
    if (!m) return;
    inRun.add(i);
    if (!/^\s*[|>][-+]?\s*(#.*)?$/.test(m[2])) return; // a one-line script
    const base = indent(line) + (line.trimStart().startsWith('- ') ? 2 : 0);
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > base); j++) inRun.add(j);
  });
  return inRun;
}

/** The trigger names under the top-level `on:` key, also written quoted (`'on':`, as YAML 1.1 linters want). */
const ON = /^(?:on|'on'|"on"):/;
function triggers(lines) {
  const at = lines.findIndex((l) => ON.test(l));
  if (at < 0) return [];
  const inline = lines[at].replace(ON, '').match(/^\s*\[?([^\]#]+)\]?/);
  if (inline && inline[1].trim()) return inline[1].split(',').map((s) => s.trim());
  const names = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || lines[i].startsWith(' ') || lines[i].startsWith('#')); i++) {
    const m = lines[i].match(/^ {2}([a-z_]+):/);
    if (m) names.push(m[1]);
  }
  return names;
}

/** Every job under the top-level `jobs:` key as { name, lines }. */
function jobs(lines) {
  const at = lines.findIndex((l) => /^jobs:/.test(l));
  if (at < 0) return [];
  const out = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || lines[i].startsWith(' ') || lines[i].startsWith('#')); i++) {
    const m = lines[i].match(/^ {2}([\w-]+):\s*$/);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && (lines[end].trim() === '' || indent(lines[end]) > 2)) end++;
    out.push({ name: m[1], lines: lines.slice(i + 1, end) });
  }
  return out;
}

test('the policy reads every workflow file', () => {
  assert.deepEqual(REUSABLE.filter((n) => !WORKFLOWS.some((w) => w.name === n)), [], 'every reusable workflow exists');
  for (const { name, lines } of WORKFLOWS) {
    assert.ok(triggers(lines).length > 0, `${name}: no trigger found under on:`);
    assert.ok(jobs(lines).length > 0, `${name}: no job found under jobs:`);
  }
});

test('every action is pinned by a full commit SHA with its version as a comment', () => {
  const bad = [];
  for (const { name, lines } of WORKFLOWS) {
    lines.forEach((line, i) => {
      const m = line.match(/^\s*(?:- )?uses:\s*(\S+)(.*)$/);
      if (!m || m[1].startsWith('./')) return;
      if (!/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(m[1]) || !/#\s*v?\d/.test(m[2])) bad.push(`${name}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, [], 'pin each action as owner/repo@<40-char SHA> # vX.Y.Z');
});

test('every workflow grants nothing at the top and every job declares its permissions', () => {
  const top = WORKFLOWS.filter(({ lines }) => !lines.some((l) => /^permissions:\s*\{\}\s*(#.*)?$/.test(l))).map((w) => w.name);
  assert.deepEqual(top, [], 'set `permissions: {}` at the top of each workflow');
  const bad = [];
  for (const { name, lines } of WORKFLOWS) {
    for (const job of jobs(lines)) if (!job.lines.some((l) => /^ {4}permissions:/.test(l))) bad.push(`${name}: ${job.name}`);
  }
  assert.deepEqual(bad, [], 'give each job its own narrowest `permissions:`');
});

test('every checkout sets persist-credentials: false', () => {
  const bad = [];
  for (const { name, lines } of WORKFLOWS) {
    for (const step of steps(lines)) {
      if (!step.lines.some((l) => /uses:\s*actions\/checkout@/.test(l))) continue;
      if (!step.lines.some((l) => /^\s*persist-credentials:\s*false\b/.test(code(l)))) bad.push(`${name}:${step.start + 1}`);
    }
  }
  assert.deepEqual(bad, [], 'set `with: persist-credentials: false` on actions/checkout');
});

test('no workflow runs with a privileged pull-request trigger', () => {
  const bad = WORKFLOWS.filter(({ lines }) => triggers(lines).some((t) => t === 'pull_request_target' || t === 'workflow_run')).map((w) => w.name);
  assert.deepEqual(bad, []);
});

const UNTRUSTED = /\$\{\{[^}]*\b(?:github\.event\.(?:pull_request|issue|discussion)\.(?:title|body)|github\.event\.(?:comment|review|review_comment)\.body|github\.event\.pull_request\.head\.(?:ref|label)|github\.head_ref|github\.event\.head_commit\.message|github\.event\.commits)/;

test('text an outsider controls is never pasted into a run script', () => {
  const bad = [];
  for (const { name, lines } of WORKFLOWS) {
    const inRun = runLines(lines);
    lines.forEach((line, i) => { if (inRun.has(i) && UNTRUSTED.test(line)) bad.push(`${name}:${i + 1} ${line.trim()}`); });
  }
  assert.deepEqual(bad, [], 'pass the value through `env:` and read it as "$VAR" in the script');
});

test('the reusable workflows are workflow_call only and require no secrets', () => {
  for (const { name, lines } of WORKFLOWS.filter((w) => REUSABLE.includes(w.name))) {
    assert.deepEqual(triggers(lines), ['workflow_call'], `${name}: only on: workflow_call`);
    const text = lines.map(code).join('\n');
    assert.doesNotMatch(text, /\$\{\{\s*secrets\./, `${name}: reads no secret (use github.token where a token is needed)`);
    assert.doesNotMatch(text, /^ {4}secrets:/m, `${name}: declares no secrets under workflow_call`);
  }
});

test('every runs-on that uses the runner input is the guarded expression', () => {
  assert.match(RUNS_ON, /^\$\{\{ github\.event\.repository\.private && github\.event_name != 'pull_request_target' && fromJSON\(inputs\.runner\) \|\| 'ubuntu-latest' \}\}$/);
  const bad = [];
  let seen = 0;
  for (const { name, lines } of WORKFLOWS) {
    lines.forEach((line, i) => {
      const m = code(line).match(/^\s*runs-on:\s*(.*?)\s*$/);
      if (!m || !/\binputs\.runner\b/.test(m[1])) return;
      seen++;
      if (m[1] !== RUNS_ON) bad.push(`${name}:${i + 1} ${line.trim()}`);
    });
  }
  assert.ok(seen >= 4, `found ${seen} runs-on lines using inputs.runner`);
  assert.deepEqual(bad, [], `write runs-on as ${RUNS_ON}`);
});

// Rule 8. Every expression of a workflow: each `${{ … }}` (also inside a `run:` script, where a
// shell comment is still interpolated; YAML comment lines outside scripts are skipped) and each
// `if:` value, which is an expression without `${{ }}`, folded block included. Returns
// [{ line, expr }], line 1-based.
function expressions(lines) {
  const inRun = runLines(lines);
  const text = lines.map((l, i) => (!inRun.has(i) && /^\s*#/.test(l) ? '' : l)).join('\n');
  const lineAt = (offset) => text.slice(0, offset).split('\n').length;
  const out = [];
  for (const m of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) out.push({ line: lineAt(m.index), expr: m[1] });
  lines.forEach((line, i) => {
    if (inRun.has(i)) return;
    const m = line.match(/^( *)(?:- )?if:(.*)$/);
    if (!m) return;
    let value = m[2];
    if (/^\s*[|>][-+]?\s*(#.*)?$/.test(value)) {
      value = '';
      const base = indent(line) + (line.trimStart().startsWith('- ') ? 2 : 0);
      for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > base); j++) value += `\n${lines[j]}`;
    }
    if (!value.includes('${{')) out.push({ line: i + 1, expr: value });
  });
  return out;
}

// What counts, after whitespace is dropped, the case folded (expressions ignore case) and each
// bracket with a quoted name (github.event['comment'].body, github['event']) is turned into a dot:
//   - a property `body` anywhere under github.event (github.event.issue.body, github.event.*.body,
//     github.event.commits[0].body);
//   - toJSON of github, of github.event, or of any part of the event (toJSON(github.event.issue)),
//     because the JSON of an item holds its body;
//   - the whole github context or the whole event passed to anything (format('{0}', github.event)).
// What it does not catch: a body that reaches an expression through a step output, a job output,
// a variable or an input that another step filled (only the event itself is followed here), an
// index that is not a quoted name (github.event[matrix.field]), and the text of a commit message
// (github.event.head_commit.message), which rule 5 keeps out of run scripts.
function eventBody(expr) {
  const e = expr.replace(/\s+/g, '').toLowerCase().replace(/\[(['"])([^'"\]]*)\1\]/g, '.$2');
  if (/\bgithub\.event(?:\.[\w*-]+|\[[^\]]*\])*\.body\b/.test(e)) return 'a body of the event';
  if (/\btojson\(github(?:\.event(?:\.[\w*-]+|\[[^\]]*\])*)?\)/.test(e)) return 'toJSON of the event';
  if (/\bgithub(?:\.event)?(?![\w.[])/.test(e)) return 'the whole event';
  return null;
}

test('no expression holds the body of an event', () => {
  const bad = [];
  for (const { name, lines } of WORKFLOWS) {
    for (const { line, expr } of expressions(lines)) {
      const why = eventBody(expr);
      if (why) bad.push(`${name}:${line} ${why}: ${expr.trim()}`);
    }
  }
  assert.deepEqual(bad, [], 'a body never goes into an expression, not even env: (the log prints env): read it inside the step with gh api into a file; titles and branch names go through env:');
});

test('the event-body rule catches each form it claims and leaves ids and titles alone', () => {
  for (const expr of [
    ' github.event.issue.body ', 'github.event.comment.body', 'github.event.review.body', 'github.event.pull_request.body',
    "github.event['comment'].body", 'github.event["comment"]["body"]', "github['event'].issue['body']", 'GITHUB.EVENT.ISSUE.BODY',
    'github.event.*.body', 'github.event.commits[0].body', "contains(github.event.comment.body, '/retry')",
    'toJSON(github.event)', 'toJSON( github.event.issue )', 'tojson(github.event.pull_request.head)', 'toJSON(github)',
    "toJSON(github['event'])", "format('{0}', github.event)", 'fromJSON(toJSON(github.event.comment))',
  ]) assert.ok(eventBody(expr), expr);
  for (const expr of [
    'github.event.issue.number', 'github.event.comment.id', 'github.event.pull_request.title', 'github.head_ref',
    'github.event.review.html_url', 'github.event_name', 'github.event.repository.private', 'github.token',
    "contains(github.event.pull_request.labels.*.name, 'blocked')", 'toJSON(steps.x.outputs)', 'github.event.issue.body_html_url_x',
    'github.workflow', 'github.ref',
  ]) assert.equal(eventBody(expr), null, expr);
  const sample = [
    'jobs:', '  a:', '    # ${{ github.event.issue.body }} in a YAML comment is not an expression',
    '    if: >-', '      github.event.comment.user.id == 1 &&', "      contains(github.event.comment.body, 'x')",
    '    env:', '      B: ${{ github.event.issue.body }}', '    steps:', '      - if: github.event.review.body', '        run: |',
    '          # ${{ toJSON(github.event) }} in a shell comment is still interpolated', '          echo ok',
  ];
  const found = expressions(sample).filter((x) => eventBody(x.expr)).map((x) => x.line).sort((a, b) => a - b);
  assert.deepEqual(found, [4, 8, 10, 12]);
});

/** The e-mail addresses in the `default:` lines of workflow_call inputs, as { line, email }. A regex-escaped address (`a@b\.c`) is not one. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
function defaultEmails(lines) {
  const out = [];
  lines.forEach((line, i) => {
    if (!/^ {8}default:/.test(line)) return;
    for (const [email] of code(line).matchAll(EMAIL)) out.push({ line: i + 1, email });
  });
  return out;
}
const NOREPLY = /^[0-9]+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/;

test('an e-mail address in a reusable workflow default is a GitHub noreply address', () => {
  const bad = [];
  for (const { name, lines } of WORKFLOWS.filter((w) => REUSABLE.includes(w.name))) {
    for (const { line, email } of defaultEmails(lines)) if (!NOREPLY.test(email)) bad.push(`${name}:${line} ${email}`);
  }
  assert.deepEqual(bad, [], 'a default reaches every caller: use the <id>+<login>@users.noreply.github.com address, and keep any other address in the caller');
});

test('the default e-mail rule finds plain and paired addresses and leaves regex-escaped ones alone', () => {
  const sample = [
    '      a:', '        default: 1+a@users.noreply.github.com', "        default: 'A B <2+b@users.noreply.github.com>'",
    "        default: 'A B <a.b@example.com>'", '        default: x@mail.example.org', "        default: '@hq\\.local$|(^|\\+)a@users\\.noreply\\.github\\.com$'",
    '        description: a@example.com in a description', '        default: none # a@example.com in a comment',
  ];
  const found = defaultEmails(sample);
  assert.deepEqual(found.map((f) => f.line), [2, 3, 4, 5]);
  assert.deepEqual(found.map((f) => NOREPLY.test(f.email)), [true, true, false, false]);
});

// The parsers above are what the rules stand on; check them on small inputs so a parsing slip cannot pass every rule silently.
test('the line parsers find triggers, jobs, run scripts and checkout steps', () => {
  const sample = [
    'on:', '  pull_request_target:', '    types: [opened]', '  push:', 'permissions: {}', 'jobs:', '  a:', '    steps:',
    '      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v1', '        with:', '          fetch-depth: 0',
    '      - name: Echo', '        env:', '          T: ${{ github.event.pull_request.title }}', '        run: |',
    '          echo "$T"', '          echo ${{ github.head_ref }}', '      - run: echo ok',
    '  b-2:', '    permissions:', '      contents: read', '    uses: ./.github/workflows/verify.yml',
  ];
  assert.deepEqual(triggers(sample), ['pull_request_target', 'push']);
  assert.deepEqual(triggers(['on: [push, pull_request]']), ['push', 'pull_request']);
  assert.deepEqual(triggers(["'on':", '  # a comment', '  branch_protection_rule:', '  push:', "    branches: ['main']", 'permissions: {}']), ['branch_protection_rule', 'push']);
  assert.deepEqual(triggers(['"on": [workflow_call]']), ['workflow_call']);
  assert.deepEqual(triggers(["'on': pull_request_target"]), ['pull_request_target']);
  assert.deepEqual(triggers(['online: true', "'one':", '  push:']), [], 'only the on key itself');
  assert.deepEqual(jobs(sample).map((j) => j.name), ['a', 'b-2']);
  assert.ok(jobs(sample)[1].lines.some((l) => /^ {4}permissions:/.test(l)));
  assert.ok(!jobs(sample)[0].lines.some((l) => /^ {4}permissions:/.test(l)));
  const inRun = runLines(sample);
  assert.deepEqual([...inRun].sort((a, b) => a - b), [14, 15, 16, 17]);
  assert.ok(UNTRUSTED.test(sample[16]) && UNTRUSTED.test(sample[13]), 'both spellings are recognised; only the run line is reported');
  const checkout = steps(sample).find((s) => s.lines[0].includes('actions/checkout'));
  assert.equal(checkout.lines.length, 3, 'a step ends at the next step');
  assert.ok(!checkout.lines.some((l) => /persist-credentials:\s*false/.test(l)));
});
