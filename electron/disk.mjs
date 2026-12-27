import { randomUUID } from 'node:crypto';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

/** Windows 上檔案正被播放器或防毒軟體開著時，會是這幾種錯誤，通常過一下就好。 */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
export const isHeld = (e) => HELD.has(e?.code) || ['EEXIST', 'ENOTEMPTY', 'EISDIR'].includes(e?.code);

/** 一次完成的取代。被別的程式佔用時等一下再試。 */
export async function replace(from, to, pauses = [100, 200, 400, 800]) {
  for (const ms of [...pauses, 0]) {
    try { await rename(from, to); return; } catch (e) { if (!ms || !HELD.has(e.code)) throw e; }
    await wait(ms);
  }
}
/** 先寫到旁邊再換過去，中途當掉或空間不夠都不會留下半個檔案，也不會弄壞原本的。 */
export async function writeWhole(path, data, mode) {
  const temp = join(dirname(path), `.${randomUUID()}.part`);
  try {
    await writeFile(temp, data, { flag: 'wx', flush: true, ...(mode && { mode }) });
    await replace(temp, path);
  } catch (e) { await rm(temp, { force: true }).catch(() => {}); throw e; }
}
/** 檔案不存在時回傳 undefined，其他錯誤照樣往外丟。 */
export const optional = (promise) => promise.catch((e) => { if (e.code === 'ENOENT') return undefined; throw e; });
export const exists = async (path) => !!(await optional(stat(path)));

const REASONS = {
  ENOENT: '找不到檔案', ENOSPC: '磁碟空間不夠', EDQUOT: '磁碟空間不夠', EACCES: '沒有權限讀寫這個檔案', EPERM: '沒有權限讀寫這個檔案', EBUSY: '檔案正在被其他程式使用',
  EROFS: '這個位置不能寫入', EIO: '磁碟讀寫出錯', ENAMETOOLONG: '檔名太長',
};
/** 系統的錯誤是英文的，換成看得懂的話。 */
export const explain = (e) => REASONS[e?.code] ?? e?.message ?? String(e);
