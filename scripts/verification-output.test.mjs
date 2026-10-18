import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVerificationOutput } from './verification-output.mjs';

function fixture(fn) { const root = mkdtempSync(path.join(os.tmpdir(), 'evidence-output-')); try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); } }
test('default run is private and never overwrites prior evidence', () => fixture(root => {
  const output = createVerificationOutput([], root, 'unique');
  writeFileSync(output.result, 'historical');
  assert.throws(() => createVerificationOutput([], root, 'unique'), /already exists/);
  assert.equal(readFileSync(output.result, 'utf8'), 'historical');
}));
test('accepts explicit fresh public evidence child', () => fixture(root => {
  const output = createVerificationOutput(['--evidence-dir', 'docs/evidence/new-run'], root, 'x');
  assert.equal(existsSync(output.directory), true);
}));
test('rejects traversal, root, unrelated directory and unknown options before creating output', () => fixture(root => {
  for (const location of ['../escape', 'docs/evidence', 'docs/plans', 'docs/evidence/../../../escape']) {
    assert.throws(() => createVerificationOutput(['--evidence-dir', location], root, 'x'), /must be a child/);
  }
  assert.throws(() => createVerificationOutput(['--overwrite', 'yes'], root, 'x'), /Use --evidence-dir/);
  assert.equal(existsSync(path.join(root, 'docs')), false);
}));
test('rejects symlink or Windows junction ancestors', () => fixture(root => {
  const target = createVerificationOutput(['--evidence-dir', 'docs/evidence/target'], root, 'x').directory;
  const link = path.join(root, 'docs/evidence/link');
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => createVerificationOutput(['--evidence-dir', 'docs/evidence/link/run'], root, 'x'), /symbolic link/);
  assert.equal(existsSync(path.join(target, 'run')), false);
}));
