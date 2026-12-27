import type { Project } from './model';
import { ProjectFileError, parseProject, serializeProject } from './project_file';

/** 專案資料夾裡的檔案操作，每個平台各自實作。 */
export interface ProjectFolder {
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): Promise<void>;
  /** 必須是一次完成的取代，中途斷電不能留下半個檔案。 */
  rename(from: string, to: string): Promise<void>;
}
export const PROJECT_FILE = 'project.json';
export const PREVIOUS_FILE = 'project.previous.json';
const TEMP_FILE = 'project.json.tmp';

/**
 * 先寫好新的，再把主檔改名成備份、新的改名成主檔，不用讀回來也不用重寫。
 * sure 代表主檔是自己剛存好的；不確定時先看主檔好不好，壞掉的檔案不能蓋掉好的備份。
 * 兩次改名之間當掉時沒有主檔，但新的已經完整寫好，loadProject 會接回來。
 */
export async function saveProject(folder: ProjectFolder, project: Project, sure = false): Promise<void> {
  await folder.write(TEMP_FILE, serializeProject(project));
  if (sure || readable(await folder.read(PROJECT_FILE))) await folder.rename(PROJECT_FILE, PREVIOUS_FILE);
  await folder.rename(TEMP_FILE, PROJECT_FILE);
}
const readable = (text: string | undefined): Project | undefined => { try { return text === undefined ? undefined : parseProject(text); } catch { return undefined; } };

export async function loadProject(folder: ProjectFolder): Promise<{ project: Project; recovered: boolean }> {
  const text = await folder.read(PROJECT_FILE);
  const unfinished = readable(await folder.read(TEMP_FILE));
  try {
    if (text === undefined) throw new ProjectFileError('damaged', '找不到專案檔');
    const project = parseProject(text);
    // 上次寫好了新的，卻沒能換上去，例如空間不夠或突然關機。
    if (unfinished && Date.parse(unfinished.modifiedAt) > Date.parse(project.modifiedAt)) return { project: unfinished, recovered: true };
    return { project, recovered: false };
  } catch (error) {
    if (error instanceof ProjectFileError && error.reason === 'newer') throw error;
    const spare = unfinished ?? readable(await folder.read(PREVIOUS_FILE));
    if (spare) return { project: spare, recovered: true };
    throw error;
  }
}

/** 改動後稍等一下再存；存檔期間又有改動就再存一次，永遠只有一個寫入在進行。 */
export class Autosaver {
  private pending: Project | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private failures = 0;
  /** 主檔是這次存好的，下次不用再讀回來檢查。 */
  private sure = false;
  private stopped = false;
  constructor(private folder: ProjectFolder, private onError: (e: unknown) => void, private delay = 400) {}

  schedule(project: Project): void {
    if (this.stopped) return;
    this.pending = project;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }
  /** 離開編輯畫面或 App 退到背景時呼叫。回傳 false 代表還有內容沒存成功。 */
  async flush(): Promise<boolean> {
    clearTimeout(this.timer);
    this.running ??= this.drain().finally(() => { this.running = undefined; });
    await this.running;
    return !this.pending;
  }
  /** 專案關掉了：沒存成功的內容放棄，之後也不再收。 */
  stop(): void { this.stopped = true; clearTimeout(this.timer); this.pending = undefined; }
  private async drain(): Promise<void> {
    while (this.pending) {
      const project = this.pending;
      this.pending = undefined;
      try {
        await saveProject(this.folder, project, this.sure);
        this.sure = true;
        this.failures = 0;
      } catch (e) {
        this.sure = false;
        if (this.stopped) return;
        this.pending ??= project;
        this.onError(e);
        // 可能只是暫時的（磁碟忙、空間剛好滿），過一會兒再試，間隔逐漸拉長。
        this.timer = setTimeout(() => void this.flush(), Math.min(60_000, 3000 * 2 ** this.failures++));
        return;
      }
    }
  }
}
