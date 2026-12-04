// Every caller example in the README pins a reusable workflow of this repository the way
// "Pinning by SHA" says: `uses: pacocartones/.github/.github/workflows/<file>.yml@<sha> # vX.Y.Z`,
// the SHA of a release tag with the tag as a comment, never a SHA of main with a branch and a day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
const USES = /uses: pacocartones\/\.github\/\.github\/workflows\/[^@\s]+@/;
const PINNED = /uses: pacocartones\/\.github\/\.github\/workflows\/[\w.-]+\.ya?ml@<sha> # vX\.Y\.Z$/;

test('every README caller example pins a reusable workflow to <sha> # vX.Y.Z', () => {
  const blocks = [...README.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
  const lines = blocks.flatMap((b) => b.split('\n')).filter((l) => USES.test(l));
  assert.ok(lines.length >= 7, `caller examples found: ${lines.length}`);
  for (const l of lines) assert.match(l.trimEnd(), PINNED, l.trim());
});
