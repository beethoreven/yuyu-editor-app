import type { Micros, Project } from '../core/model';
import { totalDuration } from '../core/timeline';
import { LiveAudio } from './audio';
import type { MediaPool } from './frames';
import { Stage } from './stage';

/** 看不到畫面時，多久更新一次時間（毫秒）。 */
const HIDDEN = 200;

/** 預覽：播放、暫停、跳到某個時間。 */
export class Player {
  readonly stage: Stage;
  /** 開始和停止播放時各呼叫一次，一定成對。 */
  onPlaying?: (on: boolean) => void;
  private audio: LiveAudio;
  private position: Micros = 0;
  private playing = false;
  /** 第幾次播放。等聲音的時候按了暫停又播放，前一次醒來才知道自己已經過期。 */
  private session = 0;
  /** 播放迴圈的下一步是第幾個，只有最新的那個算數，所以同時只會有一個迴圈。 */
  private beat = 0;
  private visible = true;
  private closed = false;
  private busy = false;
  private stale = false;
  /** 下一次一定要重畫，不能因為看起來一樣就跳過。 */
  private whole = true;
  /** 會用到讀取器的事排成一列，一次一件；前一格還在畫就去讀別的時間，畫面會在畫之前被關掉。 */
  private line: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();

  constructor(canvas: HTMLCanvasElement, pool: MediaPool, private project: Project, private onError: (e: unknown) => void) {
    this.stage = new Stage(canvas, pool);
    this.stage.renderer.onRestored = () => { this.stage.renew(); this.refresh(); };
    this.audio = new LiveAudio(pool, onError);
  }

  get time(): Micros { return this.position; }
  get isPlaying(): boolean { return this.playing; }

  setProject(p: Project): void {
    if (p === this.project) return;
    this.project = p;
    this.position = Math.min(this.position, totalDuration(p));
    // 播放中的畫面由下一格畫出來。
    if (this.playing) this.audio.update(p);
    else this.refresh();
    this.emit();
  }
  resize(width: number, height: number): void { this.stage.renderer.resize(width, height); this.refresh(); }
  /** 看不到時不用重畫，聲音和時間照走；回來時補畫一次。 */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.refresh();
    if (this.playing) this.next();
  }

  seek(time: Micros): void {
    this.position = Math.max(0, Math.min(Math.round(time), totalDuration(this.project)));
    if (this.playing) void this.sound();
    this.refresh();
    this.emit();
  }

  async play(): Promise<void> {
    const total = totalDuration(this.project);
    if (this.playing || this.closed || !total) return;
    if (this.position >= total - 1000) this.position = 0;
    this.toggle(true);
    if (await this.sound()) this.next();
  }
  pause(): void {
    if (!this.playing) return;
    this.audio.stop();
    this.toggle(false);
    this.refresh();
  }
  /** 開始和停止只從這裡走，通知才會成對。 */
  private toggle(on: boolean): void {
    this.playing = on;
    this.session++;
    this.beat++;
    this.onPlaying?.(on);
    this.emit();
  }
  /** 從現在的位置放聲音；放不出來就停下來說明。回傳這一次播放還算不算數。 */
  private async sound(): Promise<boolean> {
    const { session } = this;
    const current = () => this.playing && session === this.session;
    if (!current()) return false;
    try { await this.audio.start(this.project, this.position); } catch (e) {
      if (current()) { this.pause(); this.onError(e); }
      return false;
    }
    return current();
  }

  private next(): void {
    const beat = ++this.beat;
    const step = () => { if (beat === this.beat) this.step(); };
    // 看不到的時候系統可能不再叫醒畫面的迴圈，改用計時器，時間才會繼續走。
    if (this.visible) requestAnimationFrame(step); else setTimeout(step, HIDDEN);
  }
  private step(): void {
    const end = totalDuration(this.project);
    this.position = Math.min(end, Math.max(this.position, this.audio.now()));
    if (this.position >= end) { this.pause(); return; }
    if (this.visible && !this.busy) {
      this.stage.prepare(this.project, this.position);
      void this.paint();
    }
    this.emit();
    this.next();
  }

  /** 要求重畫；正在畫的時候只記下來，畫完再補最新的一次，拖動播放線時不會越積越多。 */
  refresh(): void {
    if (this.closed || !this.visible) return;
    this.whole = true;
    if (this.busy) this.stale = true; else void this.paint();
  }
  private async paint(): Promise<void> {
    this.busy = true;
    do {
      this.stale = false;
      try {
        await this.turn(() => {
          if (this.closed) return undefined;
          const lazy = !this.whole;
          this.whole = false;
          return this.stage.render(this.project, this.position, lazy);
        });
      } catch (e) { this.whole = true; if (!this.closed) this.onError(e); }
    } while (this.stale && !this.closed);
    this.busy = false;
  }
  private turn<T>(job: () => T | Promise<T>): Promise<T> {
    const run = this.line.then(job);
    this.line = run.catch(() => {});
    return run;
  }
  /** 畫出那一刻的畫面，大小和預覽一樣，不影響正在顯示的。用完要自己 close。 */
  snapshot(time: Micros): Promise<ImageBitmap> {
    return this.turn(() => this.stage.capture(this.project, time)).then((picture) => createImageBitmap(picture));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(): void { for (const l of this.listeners) l(); }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    if (this.playing) this.toggle(false);
    this.audio.dispose();
    this.stage.dispose();
  }
}
