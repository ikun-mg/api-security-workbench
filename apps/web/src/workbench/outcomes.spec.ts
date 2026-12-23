import { expect, it } from 'vitest';
import { sampleFlow } from './flow.fixture';
import { outcomeLinks } from './outcomes';

it('splits every recorded request once, so each level adds up', () => {
  const links = outcomeLinks(sampleFlow({ calls: [{ key: 'EXECUTION_CONFIRMED', total: 3, recent: 0 }, { key: 'EXECUTION_UNKNOWN', total: 1, recent: 0 }, { key: 'MANUAL_REVIEW', total: 0, recent: 0 }] }));
  const from = (source: string) => links.filter(link => link.source === source).reduce((sum, link) => sum + link.value, 0);
  const into = (target: string) => links.find(link => link.target === target)?.value;
  expect(from('全部请求')).toBe(4 + 2 + 1);
  expect([from('放行'), from('拦截')]).toEqual([into('放行'), into('拦截')]);
  expect(into('转人工')).toBeUndefined();
});
it('omits denials and replays that the role cannot see', () => {
  expect(outcomeLinks(sampleFlow({ gateway: null })).map(link => link.target)).toEqual(['放行', '上游已执行']);
});
