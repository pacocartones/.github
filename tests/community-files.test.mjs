// The community files that every repository of the account inherits:
//   1. each issue form but config.yml has exactly one top-level `type:` (Task, Bug, Feature, Docs or Data),
//      the five types have one form each, no form has a top-level `labels:` key, and blank issues are off;
//   2. every contact link in config.yml has name, url and about, and a url into this repository names a file here;
//   3. .github/labels.tsv holds seven labels, each with a name, a six-digit hex colour and a description,
//      and no name twice (compared in lower case);
//   4. each adopted text says where it comes from in its first lines (the code of conduct in its
//      Attribution section) and has a row in THIRD_PARTY.md;
//   5. the relative links between those Markdown files resolve here, #fragment included.
// Each check is a function of the text that returns its problems, and is also run on a wrong copy,
// so a check that can no longer fail shows up. Plain line parsing, no YAML dependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const FORMS_DIR = '.github/ISSUE_TEMPLATE';
const FORMS = readdirSync(join(ROOT, FORMS_DIR)).filter((n) => /\.ya?ml$/.test(n) && !/^config\.ya?ml$/.test(n)).sort()
  .map((n) => `${FORMS_DIR}/${n}`);
const TYPES = ['Task', 'Bug', 'Feature', 'Docs', 'Data'];
const REPO_URL = 'https://github.com/pacocartones/.github/blob/main/';
const DOCS = ['CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'GOVERNANCE.md', 'MAINTAINERS.md', 'SECURITY.md', 'SUPPORT.md', 'AI_POLICY.md'];
const SOURCE = /\b(?:adapted from|copied from|based on|informed by)\b/i;

/** The values of one top-level key (no indentation), unquoted. */
const topLevel = (text, key) => text.split('\n')
  .map((l) => l.match(new RegExp(`^${key}:(.*)$`)))
  .filter(Boolean)
  .map((m) => m[1].replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2'));

/** Problems of one issue form: one top-level type from TYPES, no top-level labels. */
function formProblems(name, text) {
  const out = [];
  const types = topLevel(text, 'type');
  if (types.length !== 1) out.push(`${name}: ${types.length} top-level type: keys, want 1`);
  else if (!TYPES.includes(types[0])) out.push(`${name}: type ${types[0]} is not one of ${TYPES.join(', ')}`);
  if (topLevel(text, 'labels').length) out.push(`${name}: has a top-level labels: key; the type carries the kind of work`);
  return out;
}

/** Problems of the set of forms: each type in TYPES has exactly one form. */
function typeCoverage(forms) {
  return TYPES.map((t) => [t, forms.filter(({ text }) => topLevel(text, 'type').includes(t)).map((f) => f.name)])
    .filter(([, names]) => names.length !== 1)
    .map(([t, names]) => `type ${t}: ${names.length} forms (${names.join(', ') || 'none'}), want 1`);
}

/** The entries under contact_links as objects of their keys. */
function contactLinks(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^contact_links:/.test(l));
  if (at < 0) return [];
  const out = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === '' || /^[ #-]/.test(lines[i])); i++) {
    const m = lines[i].match(/^\s*(- )?(\w+):\s*(.*?)\s*$/);
    if (!m) continue;
    if (m[1] || !out.length) out.push({});
    out[out.length - 1][m[2]] = m[3].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** Problems of config.yml: blank issues off, every link complete, every url into this repository a file here. */
function configProblems(text, exists = (p) => existsSync(join(ROOT, p))) {
  const out = [];
  if (topLevel(text, 'blank_issues_enabled').join() !== 'false') out.push('blank_issues_enabled is not false');
  const links = contactLinks(text);
  if (!links.length) out.push('no contact_links');
  links.forEach((link, i) => {
    for (const key of ['name', 'url', 'about']) if (!link[key]) out.push(`contact link ${i + 1}: no ${key}`);
    if (link.url?.startsWith(REPO_URL)) {
      const path = decodeURIComponent(link.url.slice(REPO_URL.length).replace(/[#?].*$/, ''));
      if (!path || !exists(path)) out.push(`contact link ${i + 1}: ${link.url} names no file in this repository`);
    }
  });
  return out;
}

/** Problems of labels.tsv: seven rows of name, colour and description, no name twice. */
function labelProblems(text) {
  const out = [];
  const rows = text.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  if (rows.length !== 7) out.push(`${rows.length} labels, want 7`);
  const seen = new Set();
  rows.forEach((row) => {
    const [name = '', color = '', description = '', ...rest] = row.split('\t');
    if (!name.trim() || !description.trim() || rest.length) out.push(`row ${JSON.stringify(row)}: want name<TAB>colour<TAB>description`);
    if (!/^[0-9a-fA-F]{6}$/.test(color)) out.push(`${name}: colour ${JSON.stringify(color)} is not six hex digits`);
    const key = name.trim().toLowerCase();
    if (seen.has(key)) out.push(`${name}: name repeated`);
    seen.add(key);
  });
  return out;
}

/**
 * Where a file says where it comes from. A Markdown file: its first paragraph after the title,
 * written in italics. A form: its leading comment block. The code of conduct keeps the upstream
 * text, so its source is in its Attribution section instead.
 */
function sourceLine(name, text) {
  const lines = text.split('\n');
  if (name === 'CODE_OF_CONDUCT.md') {
    const at = lines.findIndex((l) => /^## Attribution\s*$/.test(l));
    if (at < 0) return '';
    const end = lines.findIndex((l, i) => i > at && /^#{1,2} /.test(l));
    return lines.slice(at + 1, end < 0 ? undefined : end).join(' ');
  }
  if (name.endsWith('.md')) {
    if (!/^# /.test(lines[0] ?? '')) return '';
    const first = lines.slice(1).find((l) => l.trim());
    return /^\*[^*]/.test(first ?? '') ? first : '';
  }
  const head = [];
  for (const l of lines) { if (!l.startsWith('#')) break; head.push(l.replace(/^#\s?/, '')); }
  return head.join(' ');
}
const sourceProblems = (name, text) => (SOURCE.test(sourceLine(name, text)) ? []
  : [`${name}: its first lines do not say where it comes from (adapted from, copied from, based on or informed by)`]);

/** The files named in the first column of the table under "## Adopted files" in THIRD_PARTY.md. */
function thirdPartyFiles(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^## Adopted files\s*$/.test(l));
  const files = new Set();
  for (let i = at + 1; at >= 0 && i < lines.length && !/^## /.test(lines[i]); i++) {
    if (!lines[i].startsWith('|') || /^\|\s*(File|-)/.test(lines[i])) continue;
    for (const m of lines[i].split('|')[1].matchAll(/`([^`]+)`/g)) files.add(m[1]);
  }
  return files;
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens, -1, -2 for repeats. */
function anchors(text) {
  const out = new Set();
  const count = new Map();
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (!m) continue;
    const base = m[1].replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');
    const n = count.get(base) ?? 0;
    count.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

/** Problems of the relative links in one Markdown file: the file exists here and so does its #fragment. */
function linkProblems(name, text, readFile = (p) => (existsSync(join(ROOT, p)) ? read(p) : null)) {
  const out = [];
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    for (const m of line.replace(/`[^`]*`/g, '').matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const href = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue; // https:, mailto: and the like
      const [file, fragment] = href.split('#');
      const path = file ? normalize(join(dirname(name), decodeURIComponent(file))) : name;
      if (path.startsWith('..')) { out.push(`${name}:${i + 1} ${href} leaves the repository`); continue; }
      const target = path === name ? text : readFile(path);
      if (target === null) out.push(`${name}:${i + 1} ${href}: no file ${path}`);
      else if (fragment !== undefined && path.endsWith('.md') && !anchors(target).has(decodeURIComponent(fragment).toLowerCase())) {
        out.push(`${name}:${i + 1} ${href}: no heading #${fragment} in ${path}`);
      }
    }
  });
  return out;
}

test('every issue form has exactly one top-level type from the five and no labels key', () => {
  assert.ok(FORMS.length > 0, 'issue forms found');
  assert.deepEqual(FORMS.flatMap((name) => formProblems(name, read(name))), []);
  assert.deepEqual(formProblems('wrong.yml', 'name: X\ntype: Bug\ntype: Task\nlabels: [bug]\n').length, 2, 'the check catches a wrong form');
  assert.deepEqual(formProblems('wrong.yml', 'name: X\ntype: Chore\nbody:\n  - type: markdown\n').length, 1, 'the check catches an unknown type');
});

test('the five issue types are covered, one form each', () => {
  assert.deepEqual(typeCoverage(FORMS.map((name) => ({ name, text: read(name) }))), []);
  const wrong = FORMS.map((name) => ({ name, text: read(name).replace(/^type: Data$/m, 'type: Docs') }));
  assert.equal(typeCoverage(wrong).length, 2, 'the check catches a missing and a doubled type');
});

test('config.yml turns blank issues off and every contact link is complete and resolves', () => {
  const text = read(`${FORMS_DIR}/config.yml`);
  assert.deepEqual(configProblems(text), []);
  assert.equal(contactLinks(text).length, 2, 'both contact links are read');
  const wrong = text.replace('blank_issues_enabled: false', 'blank_issues_enabled: true')
    .replace('SUPPORT.md', 'SUPPORT-gone.md').replace(/^ {4}about: How.*\n/m, '');
  assert.equal(configProblems(wrong).length, 3, 'the check catches blank issues, a broken url and a missing about');
});

test('labels.tsv holds seven labels with a name, a hex colour and a description, no name twice', () => {
  const text = read('.github/labels.tsv');
  assert.deepEqual(labelProblems(text), []);
  const wrong = text.replace('fbca04', 'fbca4').replace(/^duplicate\t/m, 'Blocked\t');
  assert.equal(labelProblems(wrong).length, 2, 'the check catches a short colour and a repeated name');
  assert.equal(labelProblems(`${text}extra\tededed\tOne too many\n`).length, 1, 'the check catches an eighth label');
});

test('each adopted text says where it comes from in its first lines and has a row in THIRD_PARTY.md', () => {
  const files = [...DOCS, ...FORMS];
  assert.deepEqual(files.flatMap((name) => sourceProblems(name, read(name))), []);
  const rows = thirdPartyFiles(read('THIRD_PARTY.md'));
  assert.deepEqual(files.filter((name) => !rows.has(name)), [], 'every file has a row in THIRD_PARTY.md');
  assert.equal(sourceProblems('SUPPORT.md', read('SUPPORT.md').replace('informed by', 'about')).length, 1, 'the check catches a missing source');
  assert.equal(sourceProblems('CODE_OF_CONDUCT.md', read('CODE_OF_CONDUCT.md').replace('## Attribution', '## Credits')).length, 1,
    'the check catches a code of conduct without its Attribution section');
  assert.equal(sourceProblems(FORMS[0], read(FORMS[0]).replace(/^#.*\n/gm, '')).length, 1, 'the check catches a form without its header');
  assert.equal(thirdPartyFiles(read('THIRD_PARTY.md').replace('`SECURITY.md`', 'SECURITY')).has('SECURITY.md'), false,
    'the table reader drops a file without its row');
});

test('the relative links between the community files resolve, #fragment included', () => {
  const files = [...DOCS, 'THIRD_PARTY.md'];
  assert.deepEqual(files.flatMap((name) => linkProblems(name, read(name))), []);
  const wrong = '# T\n\n## Getting started\n\n[a](#getting-started) [b](SUPPORT.md) [c](GONE.md) [d](#nowhere) [e](SECURITY.md#no-such-heading)\n';
  assert.equal(linkProblems('X.md', wrong).length, 3, 'the check catches a missing file and two missing fragments');
});
