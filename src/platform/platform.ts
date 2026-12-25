import type { ProjectFolder } from '../core/autosave';
import type { FileWriter } from '../engine/exporter';
import type { ClaudeReply, CorrectionRequest } from '../core/correct';
import type { SpeechModel, Token } from '../core/speech';
import type { ByteSource } from '../engine/source';

export type PickKind = 'visual' | 'image' | 'audio' | 'subtitle' | 'font' | 'lut' | 'bundle';
export interface Picked { name: string; location: string }
export interface StoredProject { id: string; text: string; cover?: Blob }
export interface SavedFile { label: string; reveal?: () => void }

/** 介面和引擎只透過這裡碰到檔案；電腦和手機各有一份實作。 */
export interface Platform {
  kind: 'desktop' | 'android';
  list(): Promise<StoredProject[]>;
  /** 建立專案資料夾，回傳它的 id。 */
  create(name: string): Promise<string>;
  copy(id: string, name: string): Promise<string>;
  /** 移到垃圾桶；平台沒有垃圾桶時才真的刪除。 */
  remove(id: string): Promise<void>;
  folder(id: string): ProjectFolder;
  /** 把這個專案自己產生的檔案存進專案資料夾，回傳可用的 location。 */
  store(id: string, name: string, data: Blob): Promise<string>;
  pick(kind: PickKind, multiple: boolean): Promise<Picked[]>;
  dropped?(files: File[]): Promise<Picked[]>;
  open(projectId: string, location: string): Promise<ByteSource>;
  /** 使用者取消時回傳 undefined。 */
  saveVideo(name: string): Promise<{ writer: FileWriter; saved: SavedFile } | undefined>;
  /** 整包匯出的備份檔。 */
  saveBundle(name: string): Promise<{ writer: FileWriter; saved: SavedFile } | undefined>;
  /** 把大檔案一段一段寫進專案資料夾。 */
  place(id: string, name: string): Promise<FileWriter>;
  saveText(name: string, text: string): Promise<SavedFile | undefined>;
  /** 費時的工作期間不要讓螢幕關掉；開和關要成對呼叫。 */
  awake(on: boolean): void;
  speech: Speech;
  claude: Claude;
  /** 使用者不同意時回傳 false。 */
  askMicrophone(): Promise<boolean>;
}

export interface Speech {
  installed(models: SpeechModel[]): Promise<string[]>;
  download(model: SpeechModel, onProgress: (ratio: number) => void): Promise<void>;
  cancelDownload(id: string): void;
  remove(id: string): Promise<void>;
  /** 聲音是 16kHz 單聲道，一段一段送，不必整支放在記憶體。 */
  transcribe(model: SpeechModel, sound: AsyncIterable<Int16Array>, onProgress: (ratio: number) => void): Promise<Token[]>;
  cancel(): void;
}
/** 金鑰只存在原生層，介面只知道有沒有填。 */
export interface Claude {
  hasKey(): Promise<boolean>;
  setKey(key: string): Promise<void>;
  ask(request: CorrectionRequest): Promise<ClaudeReply>;
}
