import { Converter } from 'opencc-js/cn2t';

let convert: ((s: string) => string) | undefined;
/** 整份看起來是簡體才轉。繁體文字硬轉會把「皇后」「公里」這類字改錯。 */
export function toTaiwan(lines: string[]): string[] {
  convert ??= Converter({ from: 'cn', to: 'twp' });
  const all = lines.join('');
  const converted = convert(all);
  let changed = 0;
  const [a, b] = [[...all], [...converted]];
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) changed++;
  return changed > a.length * 0.08 ? lines.map(convert) : lines;
}
