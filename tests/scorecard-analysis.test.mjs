// The reusable scorecard-analysis.yml against the rules the Scorecard API puts on a workflow whose
// results it accepts (https://github.com/ossf/scorecard-action#workflow-restrictions), and against
// scorecard.yml, the copy of ossf/scorecard-action's example that callers may still copy: while both
// exist their job is the same, except the publish_results value, which is the input here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const WORKFLOW = read('.github/workflows/scorecard-analysis.yml');
const COPY = read('.github/workflows/scorecard.yml');
const CALLER = read('.github/workflows/scorecard-analysis-caller.yml');
const ACTIONLINT = read('.github/actionlint.yaml');

/** From the `jobs:` line to the end. */
const jobsPart = (text) => text.slice(text.indexOf('\njobs:\n') + 1);

/** The top level of the workflow: the lines before `jobs:` that are not comments or blank. */
const topLevel = (text) => text.slice(0, text.indexOf('\njobs:\n')).split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));

test('the job is scorecard.yml\'s, with publish_results taken from the input', () => {
  const own = jobsPart(WORKFLOW);
  assert.ok(own.includes('\n          publish_results: ${{ inputs.publish-results }}\n'));
  assert.equal(own.replace('publish_results: ${{ inputs.publish-results }}', 'publish_results: true'), jobsPart(COPY));
});

test('workflow_call only, with one boolean input that publishes by default', () => {
  assert.match(WORKFLOW, /\n'on':\n {2}workflow_call:\n {4}inputs:\n {6}publish-results:\n(?: {8}.*\n)*/);
  const input = WORKFLOW.match(/\n {6}publish-results:\n((?: {8}.*\n)+)/)[1];
  assert.match(input, /^ {8}type: boolean$/m);
  assert.match(input, /^ {8}default: true$/m);
  assert.equal((WORKFLOW.match(/^ {6}[\w-]+:\s*$/gm) || []).length, 1, 'no other input');
});

test('the Scorecard API rules: nothing at the top but name, on, permissions {} and cache-mode none', () => {
  const keys = topLevel(WORKFLOW).filter((l) => /^\S/.test(l)).map((l) => l.split(':')[0]);
  assert.deepEqual(keys, ['---', 'name', "'on'", 'permissions', 'cache-mode']);
  assert.ok(topLevel(WORKFLOW).includes('permissions: {}'));
  assert.ok(topLevel(WORKFLOW).includes('cache-mode: none'));
  assert.doesNotMatch(WORKFLOW, /^(?:env|defaults|concurrency):/m, 'no top-level env, defaults or concurrency');
});

test('the Scorecard API rules: one job on ubuntu-latest, no env, defaults, container or services, only allowed steps', () => {
  const job = jobsPart(WORKFLOW);
  assert.equal((job.match(/^ {2}[\w-]+:\s*$/gm) || []).length, 1, 'one job');
  assert.match(job, /^ {4}runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(job, /^ {4}(?:env|defaults|container|services):/m);
  assert.match(job, /\n {4}permissions:\n {6}security-events: write {2}# .*\n {6}id-token: write {2}# .*\n\n {4}steps:\n/);
  const allowed = new Set(['actions/checkout', 'actions/upload-artifact', 'github/codeql-action/upload-sarif', 'ossf/scorecard-action', 'step-security/harden-runner']);
  const uses = [...job.matchAll(/^\s+uses: ([^@\s]+)@/gm)].map((m) => m[1]);
  assert.deepEqual(uses, ['actions/checkout', 'ossf/scorecard-action', 'actions/upload-artifact', 'github/codeql-action/upload-sarif']);
  for (const u of uses) assert.ok(allowed.has(u), u);
  assert.doesNotMatch(job, /^\s+-?\s*run:/m, 'no run step');
});

test('it runs only on the default branch and fails when the API rejects the results', () => {
  assert.match(WORKFLOW, /\n {4}if: \$\{\{ github\.event\.repository\.default_branch == github\.ref_name \}\}\n/);
  assert.match(WORKFLOW, /\n {10}fail_on_publish_error: true\n/);
});

test('actionlint accepts cache-mode in this file too, and only that key', () => {
  assert.ok(ACTIONLINT.includes([
    '  .github/workflows/scorecard-analysis.yml:',
    '    ignore:',
    `      - '^unexpected key "cache-mode" for "workflow" section\\.'`,
  ].join('\n')));
});

test('the caller here: by hand only, the two permissions, by local path', () => {
  assert.match(CALLER, /\non:\n {2}workflow_dispatch: \{\}\n\npermissions: \{\}\n/);
  assert.match(CALLER, /\n {2}scorecard:\n {4}permissions:\n {6}security-events: write\n {6}id-token: write\n {4}uses: \.\/\.github\/workflows\/scorecard-analysis\.yml\n$/);
});
