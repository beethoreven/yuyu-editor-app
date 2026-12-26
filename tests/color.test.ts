import { expect, it } from 'vitest';
import { joinColor, splitColor } from '../src/core/color';

it('顏色和濃度分得開，也合得回去', () => {
  expect(splitColor('#e5484d')).toEqual({ color: '#e5484d', alpha: 1 });
  expect(splitColor('rgba(23,21,26,.78)')).toEqual({ color: '#17151a', alpha: 0.78 });
  expect(joinColor('#17151a', 0.78)).toBe('rgba(23,21,26,0.78)');
  expect(joinColor('#17151a', 1)).toBe('#17151a');
  expect(splitColor(joinColor('#ffb185', 0.05))).toEqual({ color: '#ffb185', alpha: 0.05 });
});
