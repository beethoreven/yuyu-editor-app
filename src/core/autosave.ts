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

export async function saveProject(folder: ProjectFolder, project: Project): Promise<void> {
  await folder.write(TEMP_FILE, serializeProject(project));
  const old = await folder.read(PROJECT_FILE);
  // 舊檔讀得出來才留作備份，壞掉的檔案不能蓋掉好的備份。
  if (old !== undefined && isReadable(old)) await folder.write(PREVIOUS_FILE, old);
  await folder.rename(TEMP_FILE, PROJECT_FILE);
}
const isReadable = (text: string) => { try { parseProject(text); return true; } catch { return false; } };

export async function loadProject(folder: ProjectFolder): Promise<{ project: Project; recovered: boolean }> {
  const text = await folder.read(PROJECT_FILE);
  try {
    if (text === undefined) throw new ProjectFileError('damaged', '找不到專案檔');
    return { project: parseProject(text), recovered: false };
  } catch (error) {
    if (error instanceof ProjectFileError && error.reason === 'newer') throw error;
    for (const name of [TEMP_FILE, PREVIOUS_FILE]) {
      const spare = await folder.read(name);
      if (spare !== undefined && isReadable(spare)) return { project: parseProject(spare), recovered: true };
    }
    throw error;
  }
}

/** 改動後稍等一下再存；存檔期間又有改動就再存一次，永遠只有一個寫入在進行。 */
export class Autosaver {
  private pending: Project | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private failures = 0;
  constructor(private folder: ProjectFolder, private onError: (e: unknown) => void, private delay = 400) {}

  schedule(project: Project): void {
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
  /** 使用者決定放棄沒存成功的內容。 */
  stop(): void { clearTimeout(this.timer); this.pending = undefined; }
  private async drain(): Promise<void> {
    while (this.pending) {
      const project = this.pending;
      this.pending = undefined;
      try {
        await saveProject(this.folder, project);
        this.failures = 0;
      } catch (e) {
        this.pending ??= project;
        this.onError(e);
        // 可能只是暫時的（磁碟忙、空間剛好滿），過一會兒再試，間隔逐漸拉長。
        this.timer = setTimeout(() => void this.flush(), Math.min(60_000, 3000 * 2 ** this.failures++));
        return;
      }
    }
  }
}
