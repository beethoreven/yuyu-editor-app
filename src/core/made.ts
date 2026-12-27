import type { ProjectFolder } from './autosave';

export const MADE_FILE = 'made.json';

/** App 產生的檔名都帶 8 碼編號，匯入備份時前面會多一段順序。 */
const OURS = /^(\d{2,} )*((去背|美顏|修復)-[0-9a-f]{8}\.\w+|音效-[0-9a-f]{8}\.ogg|[0-9a-f]{8}-.+\.(ttf|otf|woff2|cube))$/i;
export const isOurs = (name: string): boolean => name.length <= 255 && OURS.test(name);

/**
 * 登記這個專案裡由 App 產生、不要了可以重做的檔案（去背、美顏、修復，和匯入的字型、濾鏡、內建音效的複本）。
 * 清理時只刪登記過的，不用檔名去猜：使用者自己的影片也可能放在專案資料夾裡，刪掉就救不回來。
 * 旁白和塗鴉是使用者做的，不登記。
 */
export class Made {
  private saving: Promise<void> = Promise.resolve();
  private constructor(private readonly folder: ProjectFolder, private names: ReadonlySet<string>) {}

  /** 讀不出來就當作沒有登記過，寧可留著也不要刪錯。登記表可能是別人給的，名稱不像 App 產生的也不算。 */
  static async load(folder: ProjectFolder): Promise<Made> {
    let names: unknown;
    try { names = JSON.parse(await folder.read(MADE_FILE) ?? '[]'); } catch { names = []; }
    return new Made(folder, new Set(Array.isArray(names) ? names.filter((n) => typeof n === 'string' && isOurs(n)) : []));
  }
  /** 先登記好再產生檔案，做到一半關掉也清得到。 */
  add(...names: string[]): Promise<void> { return this.save(new Set([...this.names, ...names])); }
  drop(names: string[]): Promise<void> { const gone = new Set(names); return this.save(new Set([...this.names].filter((n) => !gone.has(n)))); }
  /** 登記過、但現在沒有任何地方在用的。 */
  unused(keep: Iterable<string>): string[] { const used = new Set(keep); return [...this.names].filter((n) => !used.has(n)); }

  private save(names: ReadonlySet<string>): Promise<void> {
    this.names = names;
    // 一個接一個寫，後面的才不會被前面的蓋掉。
    this.saving = this.saving.catch(() => {}).then(() => this.folder.write(MADE_FILE, JSON.stringify([...this.names], null, 2) + '\n'));
    return this.saving;
  }
}
