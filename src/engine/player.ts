import type { Micros, Project } from '../core/model';
import { totalDuration } from '../core/timeline';
import { LiveAudio } from './audio';
import type { MediaPool } from './frames';
import { Stage } from './stage';

/** 預覽：播放、暫停、跳到某個時間。 */
export class Player {
  readonly stage: Stage;
  private audio: LiveAudio;
  private position: Micros = 0;
  private playing = false;
  private busy = false;
  private stale = false;
  private listeners = new Set<() => void>();

  constructor(canvas: HTMLCanvasElement, pool: MediaPool, private project: Project, private onError: (e: unknown) => void) {
    this.stage = new Stage(canvas, pool);
    this.audio = new LiveAudio(pool, onError);
  }

  get time(): Micros { return this.position; }
  get isPlaying(): boolean { return this.playing; }

  setProject(p: Project): void {
    if (p === this.project) return;
    this.project = p;
    this.position = Math.min(this.position, totalDuration(p));
    if (this.playing) void this.audio.start(p, this.position);
    else this.refresh();
    this.emit();
  }
  resize(width: number, height: number): void { this.stage.renderer.resize(width, height); this.refresh(); }

  seek(time: Micros): void {
    this.position = Math.max(0, Math.min(Math.round(time), totalDuration(this.project)));
    if (this.playing) void this.audio.start(this.project, this.position);
    this.refresh();
    this.emit();
  }

  async play(): Promise<void> {
    const total = totalDuration(this.project);
    if (this.playing || !total) return;
    if (this.position >= total - 1000) this.position = 0;
    this.playing = true;
    this.emit();
    await this.audio.start(this.project, this.position);
    const loop = async () => {
      if (!this.playing) return;
      const end = totalDuration(this.project);
      this.position = Math.min(end, Math.max(this.position, this.audio.now()));
      if (this.position >= end) { this.pause(); return; }
      if (!this.busy) {
        this.stage.prepare(this.project, this.position);
        void this.paint();
      }
      this.emit();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.audio.stop();
    this.refresh();
    this.emit();
  }

  /** 要求重畫；正在畫的時候只記下來，畫完再補最新的一次，拖動播放線時不會越積越多。 */
  refresh(): void { if (this.busy) this.stale = true; else void this.paint(); }

  private async paint(): Promise<void> {
    this.busy = true;
    try {
      do {
        this.stale = false;
        await this.stage.render(this.project, this.position);
      } while (this.stale);
    } catch (e) { this.onError(e); } finally { this.busy = false; }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(): void { for (const l of this.listeners) l(); }
  dispose(): void { this.playing = false; this.listeners.clear(); this.audio.dispose(); this.stage.dispose(); }
}
