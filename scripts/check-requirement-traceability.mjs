import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Deliberately parse the repository's documented scope-cell grammar, not prose.
export function expandScope(value) {
  let family;
  const ids = [];
  for (const part of value.replaceAll('`', '').replace(/\s/g, '').split(/[、,，]/u)) {
    const match = /^(?:REQ-([FASN])-)?(\d{3})(?:[～~](?:REQ-([FASN])-)?(\d{3}))?$/u.exec(part);
    assert.ok(match, `Invalid requirement scope: ${value}`);
    family = match[1] ?? family;
    assert.ok(family, `Missing requirement family: ${value}`);
    assert.ok(!match[3] || match[3] === family, `Cross-family range: ${value}`);
    const first = Number(match[2]);
    const last = Number(match[4] ?? match[2]);
    assert.ok(first > 0 && last >= first, `Invalid requirement range: ${value}`);
    for (let n = first; n <= last; n++) ids.push(`REQ-${family}-${String(n).padStart(3, '0')}`);
  }
  return ids;
}

export function auditRequirements(specification, matrix) {
  const definitions = [...specification.matchAll(/^-\s+`(REQ-[^`]+)`\s+(.+)$/gm)].map(m => m[1]);
  assert.ok(definitions.length, 'No requirement definitions');
  const defined = new Set();
  const counts = { F: 0, A: 0, S: 0, N: 0 };
  for (const id of definitions) {
    assert.match(id, /^REQ-[FASN]-(?!000)\d{3}$/, `Invalid definition: ${id}`);
    assert.ok(!defined.has(id), `Duplicate definition: ${id}`);
    defined.add(id); counts[id[4]]++;
  }

  const summary = specification.match(/^- 当前需求规模：([^\r\n]+)$/m)?.[1];
  const total = summary?.match(/^(\d+)\s*项/u);
  if (total) {
    assert.equal(Number(total[1]), defined.size, 'Declared requirement total differs from definitions');
    for (const m of summary.matchAll(/`REQ-([FASN])`\s*(\d+)\s*项/gu)) {
      assert.equal(Number(m[2]), counts[m[1]], `Declared REQ-${m[1]} count differs from definitions`);
    }
  }

  const section = /^## 2\. 模块追踪\s*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(matrix)?.[1];
  assert.ok(section, 'Module traceability section missing');
  const tracked = new Set();
  let rows = 0;
  for (const line of section.split(/\r?\n/).filter(l => l.startsWith('|'))) {
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    if (cells[0] === '需求范围' || cells.every(c => /^:?-+:?$/.test(c))) continue;
    assert.equal(cells.length, 6, 'Trace row must have six columns');
    assert.ok(cells.every(Boolean), 'Trace row has empty column');
    for (const id of expandScope(cells[0])) {
      assert.ok(defined.has(id), `Undefined traced requirement: ${id}`);
      tracked.add(id);
    }
    rows++;
  }
  const missing = [...defined].filter(id => !tracked.has(id));
  assert.equal(missing.length, 0, `Requirements missing module rows: ${missing.join(', ')}`);
  return { requirement_traceability: 'passed', definitions: defined.size, counts,
    traced_definitions: tracked.size, module_rows: rows, implementation_verified: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const read = file => readFileSync(path.join(root, file), 'utf8');
    console.log(JSON.stringify(auditRequirements(read('docs/需求规格说明书.md'), read('docs/需求追踪矩阵.md'))));
  } catch (error) {
    console.error(JSON.stringify({ requirement_traceability: 'failed', error: error.message }));
    process.exitCode = 1;
  }
}
