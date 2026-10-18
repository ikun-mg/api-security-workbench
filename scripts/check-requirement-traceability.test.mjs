import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRequirements, expandScope } from './check-requirement-traceability.mjs';

const spec = '- `REQ-F-001` first\n- `REQ-F-002` second\n- `REQ-N-001` third\n';
const row = scope => `| ${scope} | design | tests | code | evidence | 未验证 |\n`;
const matrix = body => `## 2. 模块追踪\n\n| 需求范围 | 设计文档 | 测试基线 | 实现位置 | 证据 | 状态 |\n| --- | --- | --- | --- | --- | --- |\n${body}\n## 3. 暂缓范围\n`;
const valid = matrix(row('REQ-F-001～002、REQ-N-001'));

test('normal ranges and mixed families count distinct definitions, not completion', () => {
  assert.deepEqual(auditRequirements(spec, valid), { requirement_traceability: 'passed',
    definitions: 3, counts: { F: 2, A: 0, S: 0, N: 1 }, traced_definitions: 3,
    module_rows: 1, implementation_verified: false });
  assert.deepEqual(expandScope('REQ-N-001、003～004'), ['REQ-N-001', 'REQ-N-003', 'REQ-N-004']);
});
test('correct numeric summary passes; stale total and class counts fail', () => {
  assert.doesNotThrow(() => auditRequirements('- 当前需求规模：3 项（`REQ-F` 2 项）\n' + spec, valid));
  assert.throws(() => auditRequirements('- 当前需求规模：2 项\n' + spec, valid), /Declared requirement total/);
  assert.throws(() => auditRequirements('- 当前需求规模：3 项（`REQ-F` 1 项）\n' + spec, valid), /Declared REQ-F count/);
});
test('empty, duplicate and malformed definitions fail', () => {
  assert.throws(() => auditRequirements('', valid), /No requirement definitions/);
  assert.throws(() => auditRequirements(spec + '- `REQ-F-001` repeated\n', valid), /Duplicate/);
  for (const id of ['REQ-F-000', 'REQ-X-001', 'REQ-F-01']) {
    assert.throws(() => auditRequirements(spec + `- \`${id}\` invalid\n`, valid), /Invalid definition/);
  }
});
test('range grammar fails closed on reversed, cross-family and unsupported syntax', () => {
  for (const scope of ['REQ-F-002～001', 'REQ-F-001～REQ-N-002', '001', 'REQ-F-000',
    'REQ-F-001/002', 'REQ-F-001～', 'REQ-F-001 trailing', 'REQ-F-001、']) {
    assert.throws(() => expandScope(scope));
  }
});
test('out-of-definition references fail including range expansion', () => {
  assert.throws(() => auditRequirements(spec, matrix(row('REQ-F-001～003、REQ-N-001'))), /Undefined traced/);
});
test('missing mapping cannot be satisfied by incidental prose or later sections', () => {
  assert.throws(() => auditRequirements(spec, matrix(row('REQ-F-001～002')) + 'REQ-N-001\n'), /missing module rows/);
});
test('missing section and empty trace columns fail', () => {
  assert.throws(() => auditRequirements(spec, row('REQ-F-001～002、REQ-N-001')), /section missing/);
  assert.throws(() => auditRequirements(spec, valid.replace('| tests |', '| |')), /empty column/);
  assert.throws(() => auditRequirements(spec, valid.replace('| tests |', '|')), /six columns/);
});
test('CRLF and final section without following heading are supported', () => {
  assert.equal(auditRequirements(spec.replaceAll('\n', '\r\n'), valid.replaceAll('\n', '\r\n')).definitions, 3);
  assert.equal(auditRequirements(spec, valid.split('## 3.')[0]).definitions, 3);
});
