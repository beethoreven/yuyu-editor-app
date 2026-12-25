import { expect, it } from 'vitest';
import { wrap } from '../src/engine/text';

const lines = (t: string, n: number) => wrap(t, n, (s) => [...s].length);
it('標點不會跑到行首，左括號不會留在行尾', () => {
  expect(lines('一二三四，五六', 4)).toEqual(['一二三', '四，五六']);
  expect(lines('一二三「四五」', 4)).toEqual(['一二三', '「四五」']);
});
it('英文單字不拆開，手動換行保留', () => {
  expect(lines('看 Hello World', 8)).toEqual(['看 Hello', 'World']);
  expect(lines('一\n\n二', 8)).toEqual(['一', '', '二']);
});
