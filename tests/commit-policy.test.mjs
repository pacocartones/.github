// The script inside .github/workflows/commit-policy.yml, run as written there with the
// workflow's default inputs. Each case builds a throwaway repository with one new commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOW = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/commit-policy.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

/** The `run: |` block of the step with `id: policy`, dedented. */
function policyScript(text) {
  const lines = text.split('\n');
  const id = lines.findIndex((l) => /^\s+id: policy\s*$/.test(l));
  assert.ok(id > 0, 'commit-policy.yml has a step with id: policy');
  const run = lines.findIndex((l, i) => i > id && /^\s+run: \|\s*$/.test(l));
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

const SCRIPT = policyScript(WORKFLOW);
const PACO = { name: 'Paco Cartones', email: '253313177+pacocartones@users.noreply.github.com' };

function run({ name, email, message = 'change', branch, headRepo = 'pacocartones/repo', prAuthor = 'someone', pr = true, extraIdentities }) {
  const dir = mkdtempSync(join(tmpdir(), 'commit-policy-'));
  try {
    const git = (args, env = {}) => execFileSync('git', args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
    git(['init', '-q']);
    git(['-c', 'user.name=base', '-c', 'user.email=base@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message], {
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
    });
    const head = git(['rev-parse', 'HEAD']);
    const event = join(dir, 'event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { head: { repo: { full_name: headRepo } }, user: { login: prAuthor } } }));
    const script = join(dir, 'policy.sh');
    writeFileSync(script, SCRIPT);
    const res = spawnSync('bash', [script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        BASE_SHA: pr ? base : '',
        HEAD_SHA: pr ? head : '',
        MAINTAINER_NAME: inputDefault('maintainer-name'),
        MAINTAINER_EMAIL: inputDefault('maintainer-email'),
        MAINTAINER_LOGIN: inputDefault('maintainer-login'),
        BRANCH_PATTERN: inputDefault('branch-pattern'),
        MAINTAINER_PATTERNS: inputDefault('maintainer-patterns'),
        EXTRA_IDENTITIES: extraIdentities ?? inputDefault('extra-identities'),
        GITHUB_HEAD_REF: branch ?? '',
        GITHUB_EVENT_PATH: branch ? event : '',
        GITHUB_REPOSITORY: 'pacocartones/repo',
      },
    });
    return { code: res.status, out: res.stdout + res.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the inputs default to the maintainer identity and the branch naming rule', () => {
  assert.equal(inputDefault('maintainer-name'), PACO.name);
  assert.equal(inputDefault('maintainer-email'), PACO.email);
  assert.equal(inputDefault('maintainer-login'), 'pacocartones');
  const version = String.raw`v[0-9]+\.[0-9]+\.[0-9]+`;
  assert.equal(inputDefault('branch-pattern'),
    `^((feat|fix|docs|data|test|ci|chore|refactor)/((([a-z0-9]+|${version})-)+([a-z0-9]+|${version})|[a-z0-9]+|${version})|release/${version}` +
    `|bot/[a-z0-9][a-z0-9/-]*|codex-security/arp_[0-9a-f]{32}|changeset-release/main|gh-pages)$`);
  assert.equal(inputDefault('maintainer-patterns'), String.raw`^(maintainer|agent:.*)$|@hq\.local$`);
  assert.equal(inputDefault('extra-identities'), '');
});

// One table of real branch names (public repositories of the account, last 30 days): every one the
// standard accepts must pass, and every tool branch it does not list (claude/* here) must fail.
test('the branch pattern agrees with the real branch names in tests/fixtures/branch-names.txt', () => {
  const rows = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/branch-names.txt'), 'utf8')
    .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' '));
  assert.ok(rows.length > 100, 'the table holds the real names');
  const res = spawnSync('bash', ['-c', 'while read -r want name; do printf "%s" "$name" | grep -Eq -- "$P" && got=accept || got=reject; [ "$got" = "$want" ] || echo "$want $name"; done'], {
    input: rows.map((r) => r.join(' ')).join('\n') + '\n', encoding: 'utf8', env: { ...process.env, P: inputDefault('branch-pattern') },
  });
  assert.equal(res.stdout, '', `names the pattern gets wrong:\n${res.stdout}`);
});

test('a slug has no empty segment: no leading, trailing or doubled hyphen', () => {
  for (const branch of ['fix/a-b', 'chore/release-v2.15.0', 'fix/v1.2.3-notes']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 0, `${branch}\n${r.out}`);
  }
  for (const branch of ['fix/-', 'fix/a--b', 'fix/-a', 'fix/a-', 'feat/']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 1, `${branch}\n${r.out}`);
    assert.match(r.out, /Branch name/);
  }
});

test('the shared tool branches pass and other tool prefixes fail', () => {
  for (const branch of ['bot/regenerate-data', 'codex-security/arp_0123456789abcdef0123456789abcdef', 'changeset-release/main', 'gh-pages']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 0, `${branch}\n${r.out}`);
  }
  for (const branch of ['claude/zen-albattani-22a5d9', 'codex/task', 'copilot/fix-1', 'codex-security/arp_123', 'changeset-release/next', 'renovate/lodash', 'bot/', 'bot/Upper']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 1, `${branch}\n${r.out}`);
    assert.match(r.out, /Branch name/);
  }
});

test('a clean maintainer commit passes', () => {
  const r = run({ ...PACO, message: 'feat: add a thing\n\nBody.' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /commit policy: ok/);
});

test('a maintainer commit with an AI co-author trailer fails', () => {
  const r = run({ ...PACO, message: 'fix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /AI attribution/);
});

test('a maintainer commit with a generated-by footer fails', () => {
  for (const footer of ['🤖 Generated with Claude Code', 'Generated by Copilot', 'Co-authored-by: Codex <codex@openai.com>']) {
    const r = run({ ...PACO, message: `docs: thing\n\n${footer}` });
    assert.equal(r.code, 1, `${footer}\n${r.out}`);
  }
});

test('the maintainer name or login with another address fails on identity', () => {
  for (const id of [{ name: 'Paco Cartones', email: 'paco@example.com' }, { name: 'pacocartones', email: PACO.email }, { name: 'Someone', email: 'pacocartones@users.noreply.github.com' }]) {
    const r = run(id);
    assert.equal(r.code, 1, `${id.name} <${id.email}>\n${r.out}`);
    assert.match(r.out, /Maintainer identity/);
  }
});

test('a contributor keeps their own identity and attribution choices', () => {
  const r = run({ name: 'Ada Contributor', email: 'ada@example.com', message: 'fix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>' });
  assert.equal(r.code, 0, r.out);
});

test('branch names are checked on branches of the repository itself', () => {
  assert.equal(run({ ...PACO, branch: 'feat/initial-workflows' }).code, 0);
  assert.equal(run({ ...PACO, branch: 'ci/actionlint-2' }).code, 0);
  for (const branch of ['my-branch', 'feature/x', 'feat/Upper', 'feat/', 'claude/some-task']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 1, `${branch}\n${r.out}`);
    assert.match(r.out, /Branch name/);
  }
});

// Standards v2: dots only inside a version segment (vX.Y.Z between hyphens), and
// release/vX.Y.Z for the pull request that prepares that release.
test('branch names allow a version segment and release/vX.Y.Z, nothing looser', () => {
  for (const branch of ['release/v1.2.3', 'docs/pin-action-v1.8.0', 'chore/bump-v1.2.3-to-v1.3.0', 'fix/v10.0.1-regression', 'feat/initial-workflows']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 0, `${branch}\n${r.out}`);
  }
  for (const branch of [
    'docs/Pin-Action', 'docs/pin action', 'docs/a.b', 'docs/pin-action.v1.8.0', 'docs/pinv1.8.0', 'docs/pin-v1.8.0x',
    'docs/pin-v1.8', 'docs/pin-1.8.0', 'docs/pin-v1.8.0.1', 'docs/.', 'release/', 'release/next', 'release/v1.2',
    'release/1.2.3', 'release/v1.2.3-rc', 'release/V1.2.3', 'releases/v1.2.3',
  ]) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 1, `${branch}\n${r.out}`);
    assert.match(r.out, /Branch name/);
  }
});

test('fork branches and Dependabot branches are not checked for naming', () => {
  assert.equal(run({ ...PACO, branch: 'patch-1', headRepo: 'someone/repo' }).code, 0);
  assert.equal(run({ name: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com', branch: 'dependabot/npm_and_yarn/x-1.2.3', prAuthor: 'dependabot[bot]' }).code, 0);
});

test('outside a pull request there is nothing to check', () => {
  const r = run({ ...PACO, message: 'x\n\nCo-Authored-By: Claude <noreply@anthropic.com>', pr: false });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Not a pull request event/);
});

test('tool and agent identities count as maintainer commits and fail unless they use the maintainer identity', () => {
  for (const id of [
    { name: 'agent:docs', email: PACO.email },
    { name: 'Agent:Release', email: 'release@example.com' },
    { name: 'Someone', email: 'x@hq.local' },
    { name: 'Someone', email: 'X@HQ.LOCAL' },
    { name: 'maintainer', email: 'm@example.com' },
    { name: 'Maintainer', email: 'm@example.com' },
  ]) {
    const r = run(id);
    assert.equal(r.code, 1, `${id.name} <${id.email}>\n${r.out}`);
    assert.match(r.out, /Maintainer identity/);
    assert.ok(r.out.includes(`use '${PACO.name} <${PACO.email}>'`), r.out);
  }
});

test('the default patterns do not catch names or addresses that only contain the words', () => {
  for (const id of [{ name: 'Maintainer Team', email: 'team@example.com' }, { name: 'Ana', email: 'ana@hq.local.example.com' }, { name: 'Reagent:x', email: 'r@example.com' }]) {
    const r = run(id);
    assert.equal(r.code, 0, `${id.name} <${id.email}>\n${r.out}`);
  }
});

test('an outside contributor still passes, with an AI co-author trailer too', () => {
  for (const message of ['fix: thing', 'fix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>']) {
    const r = run({ name: 'Ana', email: 'ana@example.com', message });
    assert.equal(r.code, 0, `${message}\n${r.out}`);
  }
});

const EXTRA = 'Bea Example <bea@example.com>\nBea Example <bea@hq.local>';

test('with extra-identities, either listed pair passes and the maintainer pair still passes', () => {
  for (const id of [{ name: 'Bea Example', email: 'bea@example.com' }, { name: 'Bea Example', email: 'bea@hq.local' }, PACO]) {
    const r = run({ ...id, extraIdentities: EXTRA });
    assert.equal(r.code, 0, `${id.name} <${id.email}>\n${r.out}`);
  }
});

test('with extra-identities, the listed name with another address fails and lists the accepted pairs', () => {
  for (const id of [{ name: 'Bea Example', email: 'bea@other.example.com' }, { name: 'bea example', email: 'bea@example.com' }, { name: 'Someone', email: 'bea@example.com' }]) {
    const r = run({ ...id, extraIdentities: EXTRA });
    assert.equal(r.code, 1, `${id.name} <${id.email}>\n${r.out}`);
    assert.match(r.out, /Maintainer identity/);
    assert.ok(r.out.includes(`use '${PACO.name} <${PACO.email}>' or 'Bea Example <bea@example.com>' or 'Bea Example <bea@hq.local>'`), r.out);
  }
});

test('with extra-identities, an AI trailer on a listed pair fails', () => {
  const r = run({ name: 'Bea Example', email: 'bea@example.com', message: 'fix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>', extraIdentities: EXTRA });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /AI attribution/);
  assert.doesNotMatch(r.out, /Maintainer identity/);
});

test('an extra-identities line that is not a Name <email> pair fails', () => {
  const r = run({ ...PACO, extraIdentities: 'Bea Example <bea@example.com>\nbea@example.com' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Extra identities/);
});
