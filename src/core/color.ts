/** 顏色存成 #rrggbb 或 rgba()。介面上分成顏色和濃度兩件事來調。 */
export function splitColor(css: string): { color: string; alpha: number } {
  const parts = css.match(/^rgba?\(([^)]+)\)$/)?.[1].split(',').map(Number);
  if (!parts) return { color: css, alpha: 1 };
  const [r, g, b, alpha = 1] = parts;
  return { color: `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`, alpha };
}
export function joinColor(color: string, alpha: number): string {
  if (alpha >= 1) return color;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${Math.round(alpha * 100) / 100})`;
}
