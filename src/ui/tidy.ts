import { PREVIOUS_FILE } from '../core/autosave';
import { usedFiles } from '../core/bundle';
import { Made } from '../core/made';
import type { Project } from '../core/model';
import { parseProject } from '../core/project_file';
import type { Platform } from '../platform/platform';
import { boardFiles } from './clipboard';

/** 清掉登記過、又沒有任何地方在用的檔案。剛打開時還沒有復原紀錄；備份檔和剪貼簿用到的也要留。 */
export async function tidy(platform: Platform, id: string, project: Project): Promise<Made> {
  const folder = platform.folder(id);
  const made = await Made.load(folder);
  try {
    const spare = await folder.read(PREVIOUS_FILE);
    // 備份檔讀不出來的話，不知道它用到什麼，這次就不清。
    const old = made.unused([...usedFiles(project), ...(spare ? usedFiles(parseProject(spare)) : []), ...boardFiles(id)]);
    // 沒有要刪的也呼叫，平台會順便清掉上次寫到一半的暫存檔。
    await platform.tidy(id, old);
    if (old.length) await made.drop(old);
  } catch (e) { platform.log(`沒有清理專案資料夾：${(e as Error).message}`); }
  return made;
}
