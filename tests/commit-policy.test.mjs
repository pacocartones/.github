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
// The second maintainer (MAINTAINERS.md), by their GitHub noreply identity: a default of the workflow.
const LEON = { name: 'Leon Marcos', email: '261010486+LeonMAG@users.noreply.github.com' };

function run({ name, email, message = 'change', branch, headRepo = 'pacocartones/repo', prAuthor = 'someone', prAuthorId, maintainerId, extraLogins, extraIds, pr = true, extraIdentities, title, titlePattern, noEventFile = false, requireBody, mergeMessage }) {
  const dir = mkdtempSync(join(tmpdir(), 'commit-policy-'));
  try {
    const git = (args, env = {}) => execFileSync('git', args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
    const as = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
    git(['init', '-q']);
    git(['-c', 'user.name=base', '-c', 'user.email=base@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message], as);
    if (mergeMessage !== undefined) {
      // A side branch from base with one docs commit, merged with --no-ff by the same identity.
      const main = git(['rev-parse', 'HEAD']);
      git(['checkout', '-q', '-b', 'side', base]);
      git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'docs: side'], as);
      git(['checkout', '-q', main]);
      git(['-c', 'commit.gpgsign=false', 'merge', '-q', '--no-ff', '-m', mergeMessage, 'side'], as);
    }
    const head = git(['rev-parse', 'HEAD']);
    const event = join(dir, 'event.json');
    writeFileSync(event, JSON.stringify({ pull_request: { head: { repo: { full_name: headRepo } }, user: { login: prAuthor, ...(prAuthorId === undefined ? {} : { id: prAuthorId }) }, ...(title === undefined ? {} : { title }) } }));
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
        MAINTAINER_ID: maintainerId ?? inputDefault('maintainer-id'),
        EXTRA_LOGINS: extraLogins ?? inputDefault('extra-logins'),
        EXTRA_IDS: extraIds ?? inputDefault('extra-ids'),
        BRANCH_PATTERN: inputDefault('branch-pattern'),
        MAINTAINER_PATTERNS: inputDefault('maintainer-patterns'),
        EXTRA_IDENTITIES: extraIdentities ?? inputDefault('extra-identities'),
        GITHUB_HEAD_REF: branch ?? '',
        TITLE_PATTERN: titlePattern ?? (title === undefined ? '' : inputDefault('title-pattern')),
        GITHUB_EVENT_PATH: noEventFile ? '' : (branch || title !== undefined) ? event : '',
        GITHUB_REPOSITORY: 'pacocartones/repo',
        ...(requireBody === undefined ? {} : { REQUIRE_BODY: requireBody }),
      },
    });
    return { code: res.status, out: res.stdout + res.stderr, head };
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
    `|bot/[a-z0-9][a-z0-9/-]*|codex-security/arp_[0-9a-f]{32}|changeset-release/main)$`);
  assert.equal(inputDefault('maintainer-patterns'),
    String.raw`^(maintainer|agent:.*)$|@hq\.local$|^leonmag$|(^|\+)leonmag@users\.noreply\.github\.com$`);
  assert.equal(inputDefault('extra-identities'), `${LEON.name} <${LEON.email}>`);
});

test('with no caller input, a commit by the second maintainer\'s noreply identity is a maintainer commit', () => {
  const clean = run({ ...LEON, message: 'feat: add a thing\n\nBody.' });
  assert.equal(clean.code, 0, clean.out);
  assert.match(clean.out, /commit policy: ok/);
  const trailer = run({ ...LEON, message: 'fix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>' });
  assert.equal(trailer.code, 1, trailer.out);
  assert.match(trailer.out, /AI attribution in a maintainer commit/);
  assert.doesNotMatch(trailer.out, /Maintainer identity/);
  const body = run({ ...LEON, message: 'feat: add a thing', requireBody: 'true' });
  assert.equal(body.code, 1, body.out);
  assert.match(body.out, /Commit body/);
});

test('with no caller input, the second maintainer\'s name, login or noreply with another pair fails on identity', () => {
  for (const id of [
    { name: LEON.name, email: 'leon@example.com' },
    { name: 'LeonMAG', email: 'leon@example.com' },
    { name: 'Someone', email: 'leonmag@users.noreply.github.com' },
    { name: 'Someone', email: LEON.email },
    { name: 'leon marcos', email: LEON.email },
  ]) {
    const r = run(id);
    assert.equal(r.code, 1, `${id.name} <${id.email}>\n${r.out}`);
    assert.match(r.out, /Maintainer identity/);
    assert.ok(r.out.includes(`use '${PACO.name} <${PACO.email}>' or '${LEON.name} <${LEON.email}>'`), r.out);
  }
});

test('a caller that sets extra-identities replaces the default pair', () => {
  const r = run({ ...LEON, extraIdentities: 'Bea Example <bea@example.com>' });
  assert.equal(r.code, 1, 'the default pair no longer counts, but the noreply still looks like a maintainer');
  assert.match(r.out, /Maintainer identity/);
  assert.equal(run({ ...LEON, extraIdentities: `${LEON.name} <${LEON.email}>\n${LEON.name} <leon@example.com>` }).code, 0, 'a caller lists the default pair next to another address');
  assert.equal(run({ name: LEON.name, email: 'leon@example.com', extraIdentities: `${LEON.name} <${LEON.email}>\n${LEON.name} <leon@example.com>` }).code, 0);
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
  for (const branch of ['bot/regenerate-data', 'codex-security/arp_0123456789abcdef0123456789abcdef', 'changeset-release/main']) {
    const r = run({ ...PACO, branch });
    assert.equal(r.code, 0, `${branch}\n${r.out}`);
  }
  for (const branch of ['gh-pages', 'claude/zen-albattani-22a5d9', 'codex/task', 'copilot/fix-1', 'codex-security/arp_123', 'changeset-release/next', 'renovate/lodash', 'bot/', 'bot/Upper']) {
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
  for (const footer of ['🤖 Generated with Claude Code', 'Generated by Copilot', 'Co-authored-by: Codex <codex@openai.com>', 'Generated with [Claude Code](https://claude.com/claude-code)',
    'Generated with **Claude Code**', 'Generated with _[Claude Code](https://claude.com/claude-code)_', 'Generated by: Claude',
    'Generated by ChatGPT4', 'Generated with Claude3.5']) {
    const r = run({ ...PACO, message: `docs: thing\n\n${footer}` });
    assert.equal(r.code, 1, `${footer}\n${r.out}`);
  }
});

test('a maintainer commit that only mentions generation passes', () => {
  for (const line of ['generated with care', 'Generated by the release script', 'This PR was not generated with any tool',
    'generated by: cursory review', 'Generated by: a airflow DAG', 'Generated with Claudette', 'Generated by Copilots2']) {
    const r = run({ ...PACO, message: `docs: thing\n\n${line}` });
    assert.equal(r.code, 0, `${line}\n${r.out}`);
  }
});

test('the commit AI pattern is the description check\'s footer pattern plus the robot emoji', () => {
  const value = (text, name) => {
    const m = [...text.matchAll(new RegExp(`^\\s*${name}='([^']*)'\\s*$`, 'gm'))];
    assert.equal(m.length, 1, `exactly one ${name}= line`);
    return m[0][1];
  };
  const description = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/pr-description.yml'), 'utf8');
  assert.equal(value(WORKFLOW, 'ai_pattern'), `${value(description, 'footer')}|🤖`);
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
  for (const id of [
    { name: 'Maintainer Team', email: 'team@example.com' }, { name: 'Ana', email: 'ana@hq.local.example.com' }, { name: 'Reagent:x', email: 'r@example.com' },
    { name: 'leonmag2', email: 'l@example.com' }, { name: 'Ana', email: 'xleonmag@users.noreply.github.com' },
  ]) {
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

// Rule 4: the title of a pull request the maintainer opened is a Conventional Commits header.
const VALID_TITLES = ['feat: add a thing', 'fix(commit-policy): check titles', 'feat!: drop the old input', 'refactor(a.b_c/d-1)!: move it', 'chore: prepare 1.2.3'];
const INVALID_TITLES = ['add a thing', 'feature: add a thing', 'Feat: add a thing', 'FIX: thing', 'fix:thing', 'fix: ', 'fix:', 'fix(Scope): thing', 'fix(): thing', 'v1.2.3'];

test('the title pattern defaults to a Conventional Commits header with the branch types', () => {
  assert.equal(inputDefault('title-pattern'), String.raw`^(feat|fix|docs|data|test|ci|chore|refactor)(\([a-z0-9._/-]+\))?!?: [^[:space:]].*$`);
  assert.ok(inputDefault('branch-pattern').startsWith('^((feat|fix|docs|data|test|ci|chore|refactor)/'), 'the same types as the branch rule');
});

test('a maintainer pull request with a valid title passes, with and without scope and !', () => {
  for (const title of VALID_TITLES) {
    const r = run({ ...PACO, prAuthor: 'pacocartones', title });
    assert.equal(r.code, 0, `${title}\n${r.out}`);
  }
});

test('a maintainer pull request with an invalid title fails, names the title and gives an example', () => {
  for (const title of INVALID_TITLES) {
    const r = run({ ...PACO, prAuthor: 'pacocartones', title });
    assert.equal(r.code, 1, `${title}\n${r.out}`);
    assert.match(r.out, /::error title=Pull request title::/);
    assert.ok(r.out.includes(`title '${title}' does not match`), r.out);
    assert.match(r.out, /for example 'feat\(commit-policy\): /);
  }
});

test('the maintainer login is compared case-insensitively', () => {
  for (const prAuthor of ['PacoCartones', 'PACOCARTONES']) {
    assert.equal(run({ ...PACO, prAuthor, title: 'add a thing' }).code, 1, prAuthor);
    assert.equal(run({ ...PACO, prAuthor, title: 'fix: a thing' }).code, 0, prAuthor);
  }
});

test('titles of pull requests by other authors, Dependabot and Apps are not checked', () => {
  for (const prAuthor of ['someone', 'pacocartones2', 'dependabot[bot]', 'my-app[bot]']) {
    for (const title of INVALID_TITLES) {
      const r = run({ ...PACO, prAuthor, title });
      assert.equal(r.code, 0, `${prAuthor}: ${title}\n${r.out}`);
      assert.doesNotMatch(r.out, /Pull request title/);
    }
  }
});

test('a title with quotes, backticks, $() and a newline is only text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commit-policy-title-'));
  try {
    const marker = join(dir, 'ran');
    const tail = `"q" 'q' \`touch ${marker}\` $(touch ${marker}) %0A\nsecond line ::warning::x`;
    const ok = run({ ...PACO, prAuthor: 'pacocartones', title: `fix: ${tail}` });
    assert.equal(ok.code, 0, ok.out);
    const bad = run({ ...PACO, prAuthor: 'pacocartones', title: `oops ${tail}` });
    assert.equal(bad.code, 1, bad.out);
    assert.throws(() => readFileSync(marker), 'nothing in the title ran');
    const line = bad.out.split('\n').find((l) => l.startsWith('::error title=Pull request title::'));
    assert.ok(line.includes(`'oops "q" 'q' \`touch ${marker}\` $(touch ${marker}) %250A%0Asecond line ::warning::x'`), bad.out);
    assert.ok(!bad.out.split('\n').some((l) => l.startsWith('second line') || l.startsWith('::warning')), 'the newline does not start a new line');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty title-pattern turns the title check off', () => {
  assert.equal(run({ ...PACO, prAuthor: 'pacocartones', title: 'v1.2.3' }).code, 1, 'the default checks it');
  const r = run({ ...PACO, prAuthor: 'pacocartones', title: 'v1.2.3', titlePattern: '' });
  assert.equal(r.code, 0, r.out);
});

test('title-pattern overrides the default rule', () => {
  const titlePattern = '^\\[[A-Z]+-[0-9]+\\] .+$';
  assert.equal(run({ ...PACO, prAuthor: 'pacocartones', title: '[ABC-12] Add a thing', titlePattern }).code, 0);
  const r = run({ ...PACO, prAuthor: 'pacocartones', title: 'feat: add a thing', titlePattern });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`does not match ${titlePattern}.`), r.out);
});

test('with no event file the title is not checked', () => {
  const r = run({ ...PACO, prAuthor: 'pacocartones', title: 'v1.2.3', noEventFile: true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /commit policy: ok/);
});

test('outside a pull request the title is not checked', () => {
  const r = run({ ...PACO, prAuthor: 'pacocartones', title: 'v1.2.3', pr: false });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Not a pull request event/);
});

// Rule 4 knows the maintainer by numeric account id as well as by login.
test('maintainer-id defaults to the numeric id of the maintainer account', () => {
  assert.equal(inputDefault('maintainer-id'), '253313177');
  assert.match(WORKFLOW, /\n {10}MAINTAINER_ID: \$\{\{ inputs\.maintainer-id \}\}\n/);
});

test('the id matches and the login does not (renamed account): the title is checked', () => {
  const bad = run({ ...PACO, prAuthor: 'paco-renamed', prAuthorId: 253313177, title: 'add a thing' });
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /::error title=Pull request title::/);
  assert.equal(run({ ...PACO, prAuthor: 'paco-renamed', prAuthorId: 253313177, title: 'fix: a thing' }).code, 0);
});

test('the login matches and the id does not: the title is checked, as today', () => {
  const r = run({ ...PACO, prAuthor: 'pacocartones', prAuthorId: 12345678, title: 'add a thing' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Pull request title/);
});

test('neither the id nor the login matches: the title is not checked', () => {
  for (const prAuthorId of [12345678, 1253313177, 2533131770, 25331317]) {
    const r = run({ ...PACO, prAuthor: 'someone', prAuthorId, title: 'add a thing' });
    assert.equal(r.code, 0, `${prAuthorId}\n${r.out}`);
    assert.doesNotMatch(r.out, /Pull request title/);
  }
});

test('an empty maintainer-id or an event without an id leaves only the login', () => {
  const noInput = run({ ...PACO, prAuthor: 'paco-renamed', prAuthorId: 253313177, maintainerId: '', title: 'add a thing' });
  assert.equal(noInput.code, 0, noInput.out);
  assert.equal(run({ ...PACO, prAuthor: 'pacocartones', prAuthorId: 253313177, maintainerId: '', title: 'add a thing' }).code, 1, 'the login still decides');
  const noId = run({ ...PACO, prAuthor: 'someone', title: 'add a thing' });
  assert.equal(noId.code, 0, noId.out);
  assert.equal(run({ ...PACO, prAuthor: 'pacocartones', title: 'add a thing' }).code, 1, 'no id in the event: the login decides');
  assert.equal(run({ ...PACO, prAuthor: 'someone', prAuthorId: null, title: 'add a thing' }).code, 0, 'a null id is no id');
});

// Rule 4 with more maintainers: extra-logins (any case) and extra-ids, by default the second maintainer.
test('extra-logins and extra-ids default to the second maintainer and reach the script through env', () => {
  assert.equal(inputDefault('extra-logins'), 'LeonMAG');
  assert.equal(inputDefault('extra-ids'), '261010486');
  assert.match(WORKFLOW, /\n {10}EXTRA_LOGINS: \$\{\{ inputs\.extra-logins \}\}\n {10}EXTRA_IDS: \$\{\{ inputs\.extra-ids \}\}\n/);
  assert.equal(inputDefault('maintainer-login'), 'pacocartones', 'unchanged');
  assert.equal(inputDefault('maintainer-id'), '253313177', 'unchanged');
});

test('with the defaults, the second maintainer\'s pull request title is checked, by login or by id', () => {
  for (const [prAuthor, prAuthorId] of [['LeonMAG', 261010486], ['leonmag', undefined], ['leon-renamed', 261010486]]) {
    const bad = run({ ...PACO, prAuthor, prAuthorId, title: 'add a thing' });
    assert.equal(bad.code, 1, `${prAuthor} ${prAuthorId}\n${bad.out}`);
    assert.match(bad.out, /Pull request title/);
    assert.equal(run({ ...PACO, prAuthor, prAuthorId, title: 'fix: a thing' }).code, 0, `${prAuthor} ${prAuthorId}`);
  }
  const off = run({ ...PACO, prAuthor: 'LeonMAG', prAuthorId: 261010486, extraLogins: '', extraIds: '', title: 'add a thing' });
  assert.equal(off.code, 0, `empty extra-logins and extra-ids leave only the owner\n${off.out}`);
});

test('a login of extra-logins, in any case, gets the title check', () => {
  for (const prAuthor of ['LeonMAG', 'leonmag', 'LEONMAG']) {
    for (const extraLogins of ['LeonMAG', 'someone leonmag', '  other   LeonMAG  ']) {
      const bad = run({ ...PACO, prAuthor, extraLogins, title: 'add a thing' });
      assert.equal(bad.code, 1, `${prAuthor} / ${extraLogins}\n${bad.out}`);
      assert.match(bad.out, /::error title=Pull request title::/);
      assert.equal(run({ ...PACO, prAuthor, extraLogins, title: 'fix: a thing' }).code, 0, `${prAuthor} / ${extraLogins}`);
    }
  }
  assert.equal(run({ ...PACO, prAuthor: 'pacocartones', extraLogins: 'LeonMAG', title: 'add a thing' }).code, 1, 'maintainer-login still counts');
});

test('an id of extra-ids gets the title check, even after a rename', () => {
  for (const extraIds of ['261010486', '42 261010486', ' 261010486 ']) {
    const bad = run({ ...PACO, prAuthor: 'leon-renamed', prAuthorId: 261010486, extraIds, title: 'add a thing' });
    assert.equal(bad.code, 1, `${extraIds}\n${bad.out}`);
    assert.match(bad.out, /Pull request title/);
    assert.equal(run({ ...PACO, prAuthor: 'leon-renamed', prAuthorId: 261010486, extraIds, title: 'fix: a thing' }).code, 0, extraIds);
  }
  const onlyExtra = run({ ...PACO, prAuthor: 'leon-renamed', prAuthorId: 261010486, maintainerId: '', extraIds: '261010486', title: 'add a thing' });
  assert.equal(onlyExtra.code, 1, 'an empty maintainer-id leaves the extra ids');
  assert.equal(run({ ...PACO, prAuthor: 'paco-renamed', prAuthorId: 253313177, extraIds: '261010486', title: 'add a thing' }).code, 1, 'maintainer-id still counts');
});

test('with extra-logins and extra-ids, other authors are still not checked', () => {
  for (const [prAuthor, prAuthorId] of [['someone', 12345678], ['leonmag2', 2610104860], ['someone', 26101048], ['dependabot[bot]', 49699333], ['someone', undefined]]) {
    const r = run({ ...PACO, prAuthor, prAuthorId, extraLogins: 'LeonMAG', extraIds: '261010486', title: 'add a thing' });
    assert.equal(r.code, 0, `${prAuthor} ${prAuthorId}\n${r.out}`);
    assert.doesNotMatch(r.out, /Pull request title/);
  }
});

test('this repository\'s caller passes only what differs from the defaults', () => {
  const caller = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/commit-policy-caller.yml'), 'utf8').replace(/\r\n/g, '\n');
  const inputs = [...caller.split('\n    with:\n')[1].matchAll(/^ {6}([a-z-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(inputs, ['require-body']);
  assert.doesNotMatch(caller, /LeonMAG|261010486/i, 'the second maintainer comes from the defaults');
});

// Rule 5 (require-body, off by default): a maintainer commit other than docs, chore or a merge has a body.
const bodyError = (head, header, type) =>
  `::error title=Commit body::${head.slice(0, 10)} "${header}": a maintainer commit of type ${type} needs a body that says why (rule 5, require-body).`;

test('require-body defaults to false, is passed to the script, and nothing changes with it', () => {
  assert.equal(inputDefault('require-body'), 'false');
  assert.match(WORKFLOW, /\n {10}REQUIRE_BODY: \$\{\{ inputs\.require-body \}\}\n/);
  const r = run({ ...PACO, message: 'feat: add a thing', requireBody: inputDefault('require-body') });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Commit body/);
});

test('with require-body, a maintainer feat commit without body fails with the exact message', () => {
  const r = run({ ...PACO, message: 'feat: add a thing', requireBody: 'true' });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.split('\n').includes(bodyError(r.head, 'feat: add a thing', 'feat')), r.out);
});

test('with require-body, a one-line body or only a trailer line passes', () => {
  for (const message of ['feat: add a thing\n\nThe callers need it.', 'fix: a thing\n\nRefs: #1']) {
    const r = run({ ...PACO, message, requireBody: 'true' });
    assert.equal(r.code, 0, `${message}\n${r.out}`);
    assert.doesNotMatch(r.out, /Commit body/);
  }
});

test('with require-body, only a blank line or only spaces after the header fails', () => {
  for (const message of ['feat: add a thing\n\n', 'feat: add a thing\n\n   \n \t \n']) {
    const r = run({ ...PACO, message, requireBody: 'true' });
    assert.equal(r.code, 1, `${JSON.stringify(message)}\n${r.out}`);
    assert.ok(r.out.split('\n').includes(bodyError(r.head, 'feat: add a thing', 'feat')), r.out);
  }
});

test('with require-body, docs and chore commits without body pass', () => {
  for (const message of ['docs: fix a link', 'chore: bump a pin', 'docs(readme): fix a link', 'chore!: drop a file']) {
    const r = run({ ...PACO, message, requireBody: 'true' });
    assert.equal(r.code, 0, `${message}\n${r.out}`);
  }
});

test('with require-body, a type with scope and ! names the type only', () => {
  const r = run({ ...PACO, message: 'feat(x)!: drop the old input', requireBody: 'true' });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.split('\n').includes(bodyError(r.head, 'feat(x)!: drop the old input', 'feat')), r.out);
});

test('with require-body, a header that is not Conventional uses its text before the first colon as the type', () => {
  const r = run({ ...PACO, message: 'Update: the readme', requireBody: 'true' });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.split('\n').includes(bodyError(r.head, 'Update: the readme', 'Update')), r.out);
});

test('with require-body, a merge commit is not checked', () => {
  const r = run({ ...PACO, message: 'feat: add a thing\n\nThe callers need it.', mergeMessage: 'feat: merge side', requireBody: 'true' });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Commit body/);
});

test('with require-body, an outside contributor commit without body passes', () => {
  const r = run({ name: 'Ana', email: 'ana@example.com', message: 'feat: add a thing', requireBody: 'true' });
  assert.equal(r.code, 0, r.out);
});

test('with require-body, only the exact value true turns the rule on', () => {
  for (const requireBody of ['false', '', 'TRUE', 'yes', '1']) {
    const r = run({ ...PACO, message: 'feat: add a thing', requireBody });
    assert.equal(r.code, 0, `${requireBody}\n${r.out}`);
  }
});

test('with require-body, the message holds no text of the body and the header is only text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'commit-policy-body-'));
  try {
    const marker = join(dir, 'ran');
    const header = `feat: "q" 'q' \`touch ${marker}\` $(touch ${marker}) 100%`;
    const r = run({ ...PACO, message: `${header}\n\n  \n`, requireBody: 'true' });
    assert.equal(r.code, 1, r.out);
    assert.throws(() => readFileSync(marker), 'nothing in the header ran');
    const lines = r.out.split('\n').filter((l) => l.startsWith('::error title=Commit body::'));
    assert.equal(lines.length, 1, r.out);
    assert.equal(lines[0], bodyError(r.head, header.replaceAll('%', '%25'), 'feat'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // A commit with a body passes and its text is never printed.
  const ok = run({ ...PACO, message: 'feat: add a thing\n\nSECRET-BODY-TEXT', requireBody: 'true' });
  assert.equal(ok.code, 0, ok.out);
  assert.doesNotMatch(ok.out, /SECRET-BODY-TEXT/);
});
