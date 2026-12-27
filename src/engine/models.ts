/** 最後一次用完多久之後放掉。 */
const IDLE = 60_000;
interface Kept<T> { wait: Promise<T>; users: number }
const all = new Set<Model<any>>();

/** 用到才載入的模型。載入要等、又很佔記憶體，所以連續用時留著，閒置一陣子就放掉。 */
export class Model<T> {
  private kept: Kept<T> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private load: () => Promise<T>, private free: (model: T) => unknown) { all.add(this); }

  async use<R>(job: (model: T) => Promise<R>): Promise<R> {
    clearTimeout(this.timer);
    const mine = (this.kept ??= { wait: this.load(), users: 0 });
    mine.users++;
    try {
      const model = await mine.wait.catch((e) => { if (this.kept === mine) this.kept = undefined; throw e; });
      return await job(model);
    } finally {
      if (!--mine.users) {
        if (this.kept === mine) this.timer = setTimeout(() => this.release(), IDLE);
        else this.end(mine);
      }
    }
  }
  /** 正在用的等用完才放掉，之後再用會重新載入。 */
  release(): void {
    clearTimeout(this.timer);
    const { kept } = this;
    this.kept = undefined;
    if (kept && !kept.users) this.end(kept);
  }
  private end(k: Kept<T>): void { void k.wait.then((m) => this.free(m)).catch(() => {}); }
}
export const releaseModels = (): void => { for (const m of all) m.release(); };
