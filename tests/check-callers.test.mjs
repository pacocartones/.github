// scripts/check-callers.mjs against fake repositories, no network: a fake .github (git init, two
// commits on main and one on a side branch) and fake callers cloned through file:// URLs, with the
// repository list injected. Each run must leave its temporary directory removed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkCallers, repoLinks, workflowCalls } from '../scripts/check-callers.mjs';

const BASE = mkdtempSync(join(tmpdir(), 'check-callers-test-'));
const HUB = join(BASE, 'hub');
const TMP = join(BASE, 'tmp');
let A; // first commit on main
let B; // second commit on main: changes verify.yml, adds new.yml
let C; // a commit on a side branch only
let n = 0;

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}
function commit(dir, message) {
  sh(dir, 'add', '-A');
  sh(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  return sh(dir, 'rev-parse', 'HEAD');
}
const callWorkflow = (inputs) => `on:\n  workflow_call:\n    inputs:\n${inputs.map((i) => `      ${i}:\n        type: string\n        default: ''\n`).join('')}jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n`;

before(() => {
  mkdirSync(HUB);
  mkdirSync(TMP);
  sh(HUB, 'init', '-q', '-b', 'main');
  write(HUB, {
    '.github/workflows/verify.yml': callWorkflow(['working-directory', 'runner']),
    '.github/workflows/not-blocked.yml': callWorkflow(['runner']),
    '.github/workflows/ci.yml': 'on:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
    'README.md': '# Hub\n\n## Pinning by SHA\n\ntext\n',
    'docs/guide.md': '# Guide\n\n## Old section\n',
  });
  A = commit(HUB, 'a');
  write(HUB, {
    '.github/workflows/verify.yml': callWorkflow(['working-directory', 'runner', 'extra-commands']),
    '.github/workflows/new.yml': callWorkflow([]),
    'docs/guide.md': '# Guide\n\n## New section\n',
  });
  B = commit(HUB, 'b');
  sh(HUB, 'switch', '-q', '-c', 'side');
  write(HUB, { 'side.md': 'side\n' });
  C = commit(HUB, 'c');
  sh(HUB, 'switch', '-q', 'main');
});
after(() => rmSync(BASE, { recursive: true, force: true }));

const GOOD_CALLS = () => ({
  '.github/workflows/verify.yml': [
    'on: [pull_request]',
    'permissions: {}',
    'jobs:',
    '  verify:',
    '    with:',
    '      working-directory: .',
    `    uses: pacocartones/.github/.github/workflows/verify.yml@${A} # main`,
    '  # old: uses: pacocartones/.github/.github/workflows/verify.yml@main',
    '  lint:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: |',
    `          echo "uses: pacocartones/.github/.github/workflows/gone.yml@${C}"`,
  ].join('\n'),
  '.github/workflows/not-blocked.yaml': `jobs:\n  not-blocked:\n    uses: 'pacocartones/.github/.github/workflows/not-blocked.yml@${B}'\n    with: { runner: '"ubuntu-latest"' }\n`,
});

/** A fake caller repository with these files; returns its entry for the repository list. */
function caller(files, required = ['verify', 'not-blocked']) {
  const dir = join(BASE, `caller-${++n}`);
  mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  write(dir, { 'README.md': '# Caller\n', ...files });
  commit(dir, 'init');
  return { name: `caller-${n}`, url: `file://${dir}`, required };
}

async function run(repos) {
  const result = await checkCallers({ repos, hub: HUB, main: 'refs/heads/main', tmpRoot: TMP, timeoutMs: 30_000 });
  assert.deepEqual(readdirSync(TMP), [], 'the temporary directory is gone');
  return { ...result, errors: result.lines.filter((l) => l.startsWith('error:')), infos: result.lines.filter((l) => l.startsWith('info:')) };
}
const callsWith = (file, line) => ({ ...GOOD_CALLS(), [file]: line });
const verifyAt = (ref, extra = '') => `jobs:\n  verify:\n    uses: pacocartones/.github/.github/workflows/${ref}${extra}\n`;

test('the good case: pins on main, inputs that exist, required callers, links that resolve', async () => {
  const repo = caller({
    ...GOOD_CALLS(),
    'docs/USAGE.md': [
      '# Usage',
      'See [pinning](https://github.com/pacocartones/.github/blob/main/README.md#pinning-by-sha) and',
      'the [workflows](https://github.com/pacocartones/.github/tree/main/.github/workflows/).',
      `Old guide: https://github.com/pacocartones/.github/blob/${A}/docs/guide.md#old-section.`,
      'Repository: <https://github.com/pacocartones/.github>, issues https://github.com/pacocartones/.github/issues/1',
    ].join('\n'),
  });
  const r = await run([repo]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.code, 0);
  assert.ok(r.infos.some((l) => l.includes('.github/workflows/verify.yml:7 verify: pinned at') && l.includes('1 commit(s) of main changed it since')), r.infos.join('\n'));
  assert.ok(r.infos.some((l) => l.includes('.github/workflows/not-blocked.yaml:3 not-blocked:') && l.includes('0 commit(s)')), r.infos.join('\n'));
  assert.ok(r.infos.some((l) => l.includes('checked 2 workflow call(s) and 3 blob or tree link(s)')), r.infos.join('\n'));
});

for (const [name, files, want] of [
  ['an unknown commit', () => callsWith('.github/workflows/verify.yml', verifyAt(`verify.yml@${'f'.repeat(40)}`)), /verify\.yml:3 verify: commit f{40} is not in/],
  ['a commit not on main', () => callsWith('.github/workflows/verify.yml', verifyAt(`verify.yml@${C}`)), /verify\.yml:3 verify: commit [0-9a-f]{40} is not on main/],
  ['a short SHA', () => callsWith('.github/workflows/verify.yml', verifyAt(`verify.yml@${A.slice(0, 7)}`)), /verify\.yml:3 verify: ref [0-9a-f]{7} is not a full 40-character commit SHA/],
  ['a file missing at the commit', () => ({ ...GOOD_CALLS(), '.github/workflows/new.yml': verifyAt(`new.yml@${A}`) }), /new\.yml:3 new: \.github\/workflows\/new\.yml does not exist at/],
  ['a workflow that is not workflow_call', () => ({ ...GOOD_CALLS(), '.github/workflows/ci.yml': verifyAt(`ci.yml@${A}`) }), /ci\.yml:3 ci: .* is not a workflow_call workflow/],
  ['an input missing at the pin', () => callsWith('.github/workflows/verify.yml', verifyAt(`verify.yml@${A}`, '\n    with:\n      extra-commands: npm run lint\n')), /verify\.yml:3 verify: input extra-commands does not exist at/],
]) {
  test(`a call with ${name} fails`, async () => {
    const r = await run([caller(files())]);
    assert.equal(r.code, 1);
    assert.equal(r.errors.length, 1, r.errors.join('\n'));
    assert.match(r.errors[0], want);
  });
}

test('the same input passed at a later pin that has it is fine', async () => {
  const r = await run([caller(callsWith('.github/workflows/verify.yml', verifyAt(`verify.yml@${B}`, '\n    with:\n      extra-commands: npm run lint\n')))]);
  assert.deepEqual(r.errors, []);
});

test('a missing required caller fails and an extra caller is information', async () => {
  const missing = await run([caller(GOOD_CALLS(), ['verify', 'not-blocked', 'codeql'])]);
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.errors.map((l) => l.replace(/caller-\d+/, 'X')), ['error: X .github/workflows missing a caller of codeql.yml']);
  const extra = await run([caller(GOOD_CALLS(), ['verify'])]);
  assert.equal(extra.code, 0);
  assert.deepEqual(extra.errors, []);
  assert.ok(extra.infos.some((l) => l.endsWith('also calls not-blocked.yml (not in its required list)')));
});

test('a link to a missing path or heading fails; code blocks, inline code and CHANGELOG.md are not read', async () => {
  const broken = [
    'https://github.com/pacocartones/.github/blob/main/GONE.md',
    'https://github.com/pacocartones/.github/blob/main/README.md#no-such-heading',
    `https://github.com/pacocartones/.github/blob/${A}/docs/guide.md#new-section`,
    `https://github.com/pacocartones/.github/blob/${A}/.github/workflows/new.yml`,
  ];
  const r = await run([caller({
    ...GOOD_CALLS(),
    'docs/LINKS.md': `# Links\n\n${broken.map((u, i) => `[l${i}](${u})`).join('\n')}\n\n\`\`\`md\n${broken.join('\n')}\n\`\`\`\n\nInline \`${broken[0]}\`.\n`,
    'CHANGELOG.md': `# Changelog\n\n${broken.join('\n')}\n`,
  })]);
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors.map((l) => l.replace(/^error: caller-\d+ /, '')), [
    'docs/LINKS.md:3 link to blob/main/GONE.md: no such path',
    'docs/LINKS.md:4 link to blob/main/README.md#no-such-heading: no such heading',
    `docs/LINKS.md:5 link to blob/${A.slice(0, 12)}/docs/guide.md#new-section: no such heading`,
    `docs/LINKS.md:6 link to blob/${A.slice(0, 12)}/.github/workflows/new.yml: no such path`,
  ]);
});

test('a repository that cannot be cloned exits 2 and the others are still checked', async () => {
  const good = caller(GOOD_CALLS());
  const r = await run([{ name: 'gone', url: `file://${join(BASE, 'no-such-repo')}`, required: ['verify'] }, good]);
  assert.equal(r.code, 2);
  assert.deepEqual(r.errors, ['error: gone - could not be read: clone failed (git exit 128)']);
  assert.ok(r.infos.some((l) => l.startsWith(`info: ${good.name} `)), 'the next repository was checked');
  assert.ok(!r.lines.some((l) => l.includes('file://')), 'no URL is printed');
});

test('the temporary directory is removed after an error too', async () => {
  const broken = { ...caller(GOOD_CALLS()), required: undefined };
  await assert.rejects(checkCallers({ repos: [broken], hub: HUB, main: 'refs/heads/main', tmpRoot: TMP }));
  assert.deepEqual(readdirSync(TMP), []);
});

test('a shallow .github is refused', async () => {
  const shallow = join(BASE, 'shallow');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${HUB}`, shallow]);
  const result = await checkCallers({ repos: [], hub: shallow, tmpRoot: TMP });
  assert.equal(result.code, 2);
  assert.deepEqual(readdirSync(TMP), []);
});

test('the parsers read the quoted and inline forms and skip comments and scripts', () => {
  const calls = workflowCalls([
    'jobs:',
    "  a: { uses: \"pacocartones/.github/.github/workflows/x.yml@1\", with: { p: 1, q: '{a,b}' } }",
    "  b:\n    uses: 'pacocartones/.github/.github/workflows/y.yml@2' # y\n    with:\n      r: 1\n      s: |\n        t: 1",
    '  # c:\n  #   uses: pacocartones/.github/.github/workflows/z.yml@3',
    '  d:\n    steps:\n      - run: |\n          uses: pacocartones/.github/.github/workflows/w.yml@4',
    '  e:\n    uses: someone/else/.github/workflows/v.yml@5',
  ].join('\n'));
  assert.deepEqual(calls.map((c) => [c.path, c.ref, c.inputs]), [
    ['.github/workflows/x.yml', '1', ['p', 'q']],
    ['.github/workflows/y.yml', '2', ['r', 's']],
  ]);
  assert.deepEqual(repoLinks('a https://github.com/pacocartones/.github-other b\n    https://github.com/pacocartones/.github/blob/main/X.md\n~~~\nhttps://github.com/pacocartones/.github/blob/main/Y.md\n~~~\n(https://github.com/pacocartones/.github/blob/main/Z.md).'),
    [{ line: 6, url: 'https://github.com/pacocartones/.github/blob/main/Z.md' }]);
});
