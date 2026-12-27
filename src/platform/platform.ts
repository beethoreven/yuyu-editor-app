import type { ProjectFolder } from '../core/autosave';
import type { ClaudeReply } from '../core/correct';
import type { Token } from '../core/speech';
import type { FileWriter } from '../engine/exporter';
import type { ByteSource } from '../engine/source';

export type PickKind = 'visual' | 'image' | 'audio' | 'subtitle' | 'font' | 'lut' | 'bundle';
export interface Picked { name: string; location: string }
/** problem 有值代表這個資料夾讀不出來，text 就沒有；其他專案不受影響。 */
export interface StoredProject { id: string; text?: string; cover?: Blob; problem?: string }
/** note 是要另外告訴使用者的事，例如原本的檔案正在使用，改存成別的檔名。寫完（close）之後才準。 */
export interface SavedFile { label: string; note?: string; reveal?: () => void }

/** 介面和引擎只透過這裡碰到檔案；電腦和手機各有一份實作。 */
export interface Platform {
  kind: 'desktop' | 'android';
  list(): Promise<StoredProject[]>;
  /**
   * 開一個還沒完成的專案資料夾，回傳它的 id；內容都放好之後用 finish 換成正式的名稱，回傳新的 id。
   * 沒有 finish 的不會出現在清單裡，中途離開留下的下次啟動時清掉。
   */
  stage(): Promise<string>;
  finish(staged: string, name: string): Promise<string>;
  /** 把整個專案複製成還沒完成的資料夾，回傳它的 id。 */
  copy(id: string): Promise<string>;
  /** 移到垃圾桶；平台沒有垃圾桶、或是還沒完成的資料夾，就真的刪除。 */
  remove(id: string): Promise<void>;
  folder(id: string): ProjectFolder;
  /** 把這個專案自己產生的檔案存進專案資料夾，回傳可用的 location。先寫暫存檔再換名，不會留下半個檔案。 */
  store(id: string, name: string, data: Blob): Promise<string>;
  /** 把大檔案一段一段寫進專案資料夾；close 之後才會出現正式的檔案。 */
  place(id: string, name: string): Promise<FileWriter>;
  /** 刪掉專案資料夾裡的這幾個檔案。只能給 App 自己產生並登記過的，不可以用檔名去猜：使用者的影片也可能放在這裡。 */
  tidy(id: string, names: string[]): Promise<void>;
  pick(kind: PickKind, multiple: boolean): Promise<Picked[]>;
  dropped?(files: File[]): Promise<Picked[]>;
  open(projectId: string, location: string): Promise<ByteSource>;
  /** 使用者取消時回傳 undefined。 */
  saveVideo(name: string): Promise<{ writer: FileWriter; saved: SavedFile } | undefined>;
  /** 整包匯出的備份檔。 */
  saveBundle(name: string): Promise<{ writer: FileWriter; saved: SavedFile } | undefined>;
  saveText(name: string, text: string): Promise<SavedFile | undefined>;
  /** 費時的工作期間不要讓電腦睡著或手機關掉螢幕；screen 是電腦的螢幕也不要關（播放、錄音時）。開和關要成對呼叫。 */
  awake(on: boolean, screen?: boolean): void;
  /** App 看不到（手機退到背景、電腦縮到最小）和回來時通知，回傳取消通知的函式。 */
  onBackground(listener: (hidden: boolean) => void): () => void;
  /** 用系統的瀏覽器打開發布頁。App 自己不連線。 */
  openReleases(): void;
  /** 記下出錯的原因，方便之後查。不能放金鑰和字幕內容。 */
  log(text: string): void;
  openLog?(): void;
  speech: Speech;
  claude: Claude;
  /** 使用者不同意時回傳 false。 */
  askMicrophone(): Promise<boolean>;
}

/** 模型的網址、大小和檢查碼在 src/shared/models.json，由原生層自己讀，介面只給 id。 */
export interface Speech {
  installed(): Promise<string[]>;
  /** 正在下載的模型和進度（0 到 1）。 */
  downloading(): Promise<Record<string, number>>;
  /** 下載完成才結束；同一個已經在下載時，接著等同一次的結果。 */
  download(id: string, onProgress: (ratio: number) => void): Promise<void>;
  cancelDownload(id: string): void;
  remove(id: string): Promise<void>;
  /** 聲音是 16kHz 單聲道，一段一段送，不必整支放在記憶體。取消（signal）之後不管在哪一步都會停，並丟出錯誤。 */
  transcribe(id: string, sound: AsyncIterable<Int16Array>, onProgress: (ratio: number) => void, signal: AbortSignal): Promise<Token[]>;
}
/** content 是要校對的內容；其他部分由原生層照 src/shared/claude.json 組好，介面改不了。 */
export interface ClaudeRequest { model: string; content: string }
/** 金鑰只存在原生層，介面只知道有沒有填。解不開的當成沒填。 */
export interface Claude {
  hasKey(): Promise<boolean>;
  setKey(key: string): Promise<void>;
  /** 取消（signal）時真的中斷連線。 */
  ask(request: ClaudeRequest, signal: AbortSignal): Promise<ClaudeReply>;
}
