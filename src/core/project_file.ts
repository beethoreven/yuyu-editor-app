import { FORMAT, type Project, VERSION } from './model';
import { captionBoxFromVersion2 } from './scene';
import { tracksFromVersion1 } from './tracks';

export class ProjectFileError extends Error {
  constructor(readonly reason: 'damaged' | 'newer', message: string) { super(message); }
}

type Raw = Record<string, any>;
/** upgrades[n] 把第 n 版升到第 n+1 版。格式每次變動就加一個，不改舊的。 */
const upgrades: Record<number, (raw: Raw) => Raw> = { 1: tracksFromVersion1, 2: captionBoxFromVersion2 };

export function parseProject(text: string, steps = upgrades, target: number = VERSION): Project {
  let raw: Raw;
  try { raw = JSON.parse(text); } catch { throw new ProjectFileError('damaged', '專案檔不完整，讀不出來'); }
  if (raw?.format !== FORMAT || !Number.isInteger(raw.version)) throw new ProjectFileError('damaged', '這不是羽瑜影音的專案檔');
  if (raw.version > target) throw new ProjectFileError('newer', '這個專案是用比較新的版本做的，請先更新 App');
  while (raw.version < target) {
    const step = steps[raw.version];
    if (!step) throw new ProjectFileError('damaged', `無法升級第 ${raw.version} 版的專案檔`);
    raw = { ...step(raw), version: raw.version + 1 };
  }
  if (!Array.isArray(raw.clips) || !Array.isArray(raw.items) || (target >= 2 && !Array.isArray(raw.tracks)) || typeof raw.media !== 'object' || !raw.media)
    throw new ProjectFileError('damaged', '專案檔缺少必要的內容');
  if (raw.clips.some((c: Raw) => !raw.media[c.mediaId])) throw new ProjectFileError('damaged', '專案檔裡有片段找不到素材紀錄');
  return raw as Project;
}

/** 有縮排：專案檔要讓人打得開、看得懂。 */
export const serializeProject = (p: Project): string => JSON.stringify(p, null, 2) + '\n';
