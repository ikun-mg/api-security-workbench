import { describe, expect, it } from 'vitest';
import { csvCell, safeTransitionMetadata } from './observability.service.js';

describe('observability evidence safety', () => {
  it.each(['=SUM(1,1)', '+cmd', '-2+3', '@formula', ' =SUM(1,1)', '\t+cmd', '\r\n@formula'])(
    'neutralizes spreadsheet formula input %s',
    (input) => expect(csvCell(input)).toBe(`"'${input}"`),
  );

  it('quotes CSV content and doubles embedded quotes', () => {
    expect(csvCell('safe,"value"')).toBe('"safe,""value"""');
  });

  it('only exposes allowlisted scalar transition metadata', () => {
    expect(safeTransitionMetadata({
      policy_version: 3,
      instance_id: 'api-a',
      error_code: null,
      input: 'secret',
      nested: { token: 'secret' },
    })).toEqual({ policy_version: 3, instance_id: 'api-a' });
  });
});
