#!/usr/bin/env node
// Checks the repositories that call the reusable workflows of pacocartones/.github, from outside:
//   a. every `uses: pacocartones/.github/.github/workflows/<name>.yml@<ref>` in their workflows
//      pins a full 40-character commit that is on this repository's main, the file exists at that
//      commit, it is a workflow_call workflow, and every input passed under `with:` exists there;
//      how many commits of main changed that file since the pin is printed as information;
//   b. every link to https://github.com/pacocartones/.github in their Markdown files (not in
//      CHANGELOG.md, not in code) resolves: blob/main and tree/main paths exist on main, a
//      blob/<sha> path exists at that commit, and a #fragment of a Markdown file names a heading;
//   c. each repository calls the workflows it must call (REPOS below); an extra caller is information;
//   d. a repository that cannot be cloned is reported and the others are still checked.
// Each repository is cloned anonymously (no credential helper, no askpass, no extra header),
// depth 1, with a time limit, into a temporary directory that is removed at the end. Exit 0 all
// right, 1 something does not resolve, 2 a repository could not be read (2 wins over 1).
// It prints one line per finding and never prints file contents or a URL. Standard library only.
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { anchors } from './markdown-anchors.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER_REPO = 'pacocartones/.github';

/** The public repositories checked, and the reusable workflows each must call. */
export const REPOS = [
  { name: 'free-llm-api-hub', url: 'https://github.com/pacocartones/free-llm-api-hub.git', required: ['commit-policy', 'not-blocked'] },
  {
    name: 'market-data-sanity-checker', url: 'https://github.com/pacocartones/market-data-sanity-checker.git',
    required: ['ai-footer-strip', 'codeql', 'commit-policy', 'not-blocked'],
  },
];

const SHA = /^[0-9a-f]{40}$/;
const indent = (line) => line.match(/^ */)[0].length;
/** A line without its YAML comment (a `#` at the start or after a space, outside quotes). */
function uncomment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).replace(/\s+$/, '');
  }
  return line.replace(/\s+$/, '');
}
const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** The YAML lines without comments, with the content of block scalars (run: |, …) blanked. */
function yamlLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(uncomment);
  for (let i = 0; i < lines.length; i++) {
    if (!/:\s*[|>][-+0-9]*$/.test(lines[i])) continue;
    const base = indent(lines[i]);
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > base); j++) { lines[j] = ''; i = j; }
  }
  return lines;
}

/** The keys of a flow mapping `{ a: 1, b: 'x' }` at its first level. */
function flowKeys(text) {
  const body = text.trim().replace(/^\{/, '').replace(/\}$/, '');
  const parts = [];
  let depth = 0;
  let quote = null;
  let part = '';
  for (const c of body) {
    if (quote) { if (c === quote) quote = null; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === ',' && depth === 0) { parts.push(part); part = ''; continue; }
    part += c;
  }
  parts.push(part);
  return parts.map((p) => p.match(/^\s*(['"]?)([\w-]+)\1\s*:/)).filter(Boolean).map((m) => m[2]);
}

/** The keys one level under the block-mapping key at line `at` (or the keys of its flow mapping). */
function childKeys(lines, at) {
  const m = lines[at].match(/:\s*(\{.*\})\s*$/);
  if (m) return flowKeys(m[1]);
  const base = indent(lines[at]) + (/^\s*- /.test(lines[at]) ? 2 : 0);
  const keys = [];
  let child = null;
  for (let j = at + 1; j < lines.length; j++) {
    if (lines[j].trim() === '') continue;
    const n = indent(lines[j]);
    if (n <= base) break;
    child ??= n;
    const k = n === child && lines[j].match(/^\s*(['"]?)([\w-]+)\1\s*:/);
    if (k) keys.push(k[2]);
  }
  return keys;
}

/**
 * Every call of a workflow of this repository in one caller workflow file:
 * [{ line, path, ref, inputs }], line 1-based, inputs the keys passed under `with:`.
 */
export function workflowCalls(text) {
  const lines = yamlLines(text);
  const out = [];
  const USES = /(^|[\s{,])uses:\s*(['"]?)([^\s'",}]+)\2/g;
  lines.forEach((line, i) => {
    for (const m of line.matchAll(USES)) {
      const target = m[3];
      const t = target.match(/^pacocartones\/\.github\/(\.github\/workflows\/[^@]+)@(.*)$/i);
      if (!t) continue;
      let inputs = [];
      if (/\{/.test(line.slice(0, m.index + 1))) {
        // A flow mapping on one line: `job: { uses: …, with: { a: 1 } }`.
        const w = line.slice(m.index).match(/\bwith:\s*(\{[^}]*\})/);
        if (w) inputs = flowKeys(w[1]);
      } else {
        // A block mapping: `with:` is a sibling of `uses:` at the same column.
        const col = line.indexOf('uses:', m.index);
        for (let j = i - 1; j >= 0 && (lines[j].trim() === '' || indent(lines[j]) >= col); j--) {
          if (indent(lines[j]) === col && /^\s*with:/.test(lines[j])) inputs = childKeys(lines, j);
        }
        for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || indent(lines[j]) >= col); j++) {
          if (indent(lines[j]) === col && /^\s*with:/.test(lines[j])) inputs = childKeys(lines, j);
        }
      }
      out.push({ line: i + 1, path: t[1], ref: t[2], inputs });
    }
  });
  return out;
}

/** Whether a workflow runs on workflow_call, and the names of its inputs. */
export function workflowCallInterface(text) {
  const lines = yamlLines(text);
  const at = lines.findIndex((l) => /^(['"]?)on\1:/.test(l));
  if (at < 0) return { isCall: false, inputs: [] };
  const inline = lines[at].replace(/^(['"]?)on\1:\s*/, '');
  if (inline) return { isCall: /\bworkflow_call\b/.test(inline), inputs: [] };
  if (!childKeys(lines, at).includes('workflow_call')) return { isCall: false, inputs: [] };
  const child = (from, key) => {
    const base = indent(lines[from]);
    let first = null;
    for (let j = from + 1; j < lines.length; j++) {
      if (lines[j].trim() === '') continue;
      const n = indent(lines[j]);
      if (n <= base) break;
      first ??= n;
      if (n === first && new RegExp(`^\\s*${key}:`).test(lines[j])) return j;
    }
    return -1;
  };
  const wc = child(at, 'workflow_call');
  const inputsAt = child(wc, 'inputs');
  return { isCall: true, inputs: inputsAt < 0 ? [] : childKeys(lines, inputsAt) };
}

/** Every link to this repository in one Markdown text, outside code: [{ line, url }]. */
export function repoLinks(text) {
  const out = [];
  let fence = null;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence || /^( {4}|\t)/.test(line)) return; // fenced or indented code
    const prose = line.replace(/(`+)[\s\S]*?\1/g, ''); // inline code spans
    for (const m of prose.matchAll(/https:\/\/github\.com\/pacocartones\/\.github(?=[/#?)\s>\]"'.,;:!]|$)[^\s)>\]"'`]*/gi)) {
      out.push({ line: i + 1, url: m[0].replace(/[.,;:!]+$/, '') });
    }
  });
  return out;
}

const git = (cwd, args, opts = {}) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
const ok = (r) => r.status === 0;

/** The environment for an anonymous clone: no askpass, no prompt, no injected git config. */
function anonymousEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_ASKPASS|SSH_ASKPASS|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)|GIT_TERMINAL_PROMPT|GH_TOKEN|GITHUB_TOKEN)$/.test(k)) continue;
    env[k] = v;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

/** Clones `url` at depth 1 into `dest`; resolves to null, or the reason it could not be read. */
function clone(url, dest, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn('git', [
      '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'http.extraHeader=', '-c', 'core.hooksPath=/dev/null',
      'clone', '--quiet', '--depth', '1', '--single-branch', '--no-tags', '--', url, dest,
    ], { env: anonymousEnv(), stdio: 'ignore' });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve('git could not be started'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) resolve(`clone did not answer within ${Math.round(timeoutMs / 1000)} s`);
      else resolve(code === 0 ? null : `clone failed (git exit ${code})`);
    });
  });
}

/** Files under `dir` (relative paths), not following symbolic links, without .git. */
function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isDirectory()) walk(full, base, out);
    else if (st.isFile()) out.push(relative(base, full));
  }
  return out;
}

/** Checks one cloned repository against the hub; pushes { level, file, what } findings. */
function checkRepo(repo, dir, hub, main, findings) {
  const fail = (file, what) => findings.push({ level: 'error', repo: repo.name, file, what });
  const info = (file, what) => findings.push({ level: 'info', repo: repo.name, file, what });
  const commitKnown = new Map();
  const known = (sha) => {
    if (!commitKnown.has(sha)) commitKnown.set(sha, ok(git(hub, ['cat-file', '-e', `${sha}^{commit}`])));
    return commitKnown.get(sha);
  };
  const exists = (ref, path) => ok(git(hub, ['cat-file', '-e', `${ref}:${path}`]));
  const show = (ref, path) => { const r = git(hub, ['show', `${ref}:${path}`]); return ok(r) ? r.stdout : null; };

  // a. the calls.
  const called = new Set();
  let calls = 0;
  let links = 0;
  const wfDir = join(dir, '.github/workflows');
  let wfFiles = [];
  try { wfFiles = readdirSync(wfDir).filter((n) => /\.ya?ml$/.test(n) && lstatSync(join(wfDir, n)).isFile()).sort(); } catch { /* none */ }
  for (const name of wfFiles) {
    const rel = `.github/workflows/${name}`;
    for (const call of workflowCalls(readFileSync(join(wfDir, name), 'utf8'))) {
      const where = `${rel}:${call.line}`;
      calls++;
      const m = call.path.match(/^\.github\/workflows\/([^/]+)\.ya?ml$/);
      if (!m) { fail(where, `${call.path} is not a workflow file of ${OWNER_REPO}`); continue; }
      called.add(m[1]);
      if (!SHA.test(call.ref)) { fail(where, `${m[1]}: ref ${call.ref} is not a full 40-character commit SHA`); continue; }
      if (!known(call.ref)) { fail(where, `${m[1]}: commit ${call.ref} is not in ${OWNER_REPO}`); continue; }
      if (!ok(git(hub, ['merge-base', '--is-ancestor', call.ref, main]))) { fail(where, `${m[1]}: commit ${call.ref} is not on main`); continue; }
      const text = show(call.ref, call.path);
      if (text === null) { fail(where, `${m[1]}: ${call.path} does not exist at ${call.ref.slice(0, 12)}`); continue; }
      const api = workflowCallInterface(text);
      if (!api.isCall) { fail(where, `${m[1]}: ${call.path} at ${call.ref.slice(0, 12)} is not a workflow_call workflow`); continue; }
      for (const input of call.inputs) {
        if (!api.inputs.includes(input)) fail(where, `${m[1]}: input ${input} does not exist at ${call.ref.slice(0, 12)}`);
      }
      const behind = git(hub, ['rev-list', '--count', `${call.ref}..${main}`, '--', call.path]).stdout.trim();
      info(where, `${m[1]}: pinned at ${call.ref.slice(0, 12)}, ${behind} commit(s) of main changed it since`);
    }
  }

  // c. the callers it must have.
  for (const name of repo.required) if (!called.has(name)) fail('.github/workflows', `missing a caller of ${name}.yml`);
  for (const name of [...called].sort()) if (!repo.required.includes(name)) info('.github/workflows', `also calls ${name}.yml (not in its required list)`);

  // b. the links.
  for (const rel of walk(dir).filter((p) => /\.md$/i.test(p) && !/(^|\/)CHANGELOG\.md$/i.test(p)).sort()) {
    for (const { line, url } of repoLinks(readFileSync(join(dir, rel), 'utf8'))) {
      const where = `${rel}:${line}`;
      const u = url.match(/^https:\/\/github\.com\/pacocartones\/\.github\/(blob|tree)\/([^/?#]+)\/([^?#]*)(\?[^#]*)?(?:#(.*))?$/i);
      if (!u) continue; // the repository itself, issues, pulls and the like
      links++;
      const [, kind, ref, rawPath, query, fragment] = u;
      let path;
      try { path = decodeURIComponent(rawPath).replace(/\/+$/, ''); } catch { fail(where, `link to ${kind}/${ref}: path is not valid URL encoding`); continue; }
      let rev;
      if (ref === 'main') rev = main;
      else if (SHA.test(ref)) {
        if (!known(ref)) { fail(where, `link to ${kind}/${ref}: commit is not in ${OWNER_REPO}`); continue; }
        rev = ref;
      } else { info(where, `link to ${kind}/${ref}/${path}: ref is neither main nor a full SHA, not checked`); continue; }
      const label = `${kind}/${SHA.test(ref) ? ref.slice(0, 12) : ref}/${path}`;
      if (path && !exists(rev, path)) { fail(where, `link to ${label}: no such path`); continue; }
      if (fragment && /\.md$/i.test(path) && !/(^|&)plain=1(&|$)/.test((query ?? '').slice(1))) {
        let anchor;
        try { anchor = decodeURIComponent(fragment).toLowerCase(); } catch { anchor = fragment.toLowerCase(); }
        if (!anchors(show(rev, path) ?? '').has(anchor)) fail(where, `link to ${label}#${fragment}: no such heading`);
      }
    }
  }
  info('-', `checked ${calls} workflow call(s) and ${links} blob or tree link(s)`);
}

/** The ref of main in the hub checkout: origin/main if it exists, else main. */
function mainRef(hub) {
  for (const ref of ['refs/remotes/origin/main', 'refs/heads/main']) if (ok(git(hub, ['rev-parse', '--verify', '--quiet', ref]))) return ref;
  return null;
}

/**
 * Runs the check. Options (all injectable for tests): repos, hub (a full clone of this repository),
 * main (its main ref), tmpRoot (where the temporary directory is made), timeoutMs per clone.
 * Returns { code, lines, workDir }.
 */
export async function checkCallers({ repos = REPOS, hub = ROOT, main, tmpRoot = tmpdir(), timeoutMs = 120_000 } = {}) {
  const findings = [];
  const workDir = mkdtempSync(join(tmpRoot, 'check-callers-'));
  const cleanup = () => rmSync(workDir, { recursive: true, force: true });
  const onSignal = (sig) => { cleanup(); process.exit(sig === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let unreadable = false;
  try {
    const ref = main ?? mainRef(hub);
    if (git(hub, ['rev-parse', '--is-shallow-repository']).stdout.trim() !== 'false' || !ref) {
      findings.push({ level: 'error', repo: OWNER_REPO, file: '-', what: 'needs a full clone of this repository with main (fetch-depth 0)' });
      unreadable = true;
    } else {
      for (const [i, repo] of repos.entries()) {
        const dest = join(workDir, String(i));
        const why = await clone(repo.url, dest, timeoutMs);
        if (why) {
          findings.push({ level: 'error', repo: repo.name, file: '-', what: `could not be read: ${why}` });
          unreadable = true;
          continue;
        }
        checkRepo(repo, dest, hub, ref, findings);
      }
    }
  } finally {
    cleanup();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
  const lines = findings.map((f) => `${f.level}: ${f.repo} ${f.file} ${f.what}`);
  const code = unreadable ? 2 : findings.some((f) => f.level === 'error') ? 1 : 0;
  return { code, lines, workDir };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { code, lines } = await checkCallers();
  for (const line of lines) console.log(line);
  console.log(code === 0 ? 'callers check: all right' : code === 1 ? 'callers check: something does not resolve' : 'callers check: a repository could not be read');
  process.exitCode = code;
}
