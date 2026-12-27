/** 拿著的時候不會被關掉；release 可以重複呼叫。 */
export interface Held<T> { value: T; release(): void }
interface Kept<T> { wait: Promise<T>; users: number; touched: number }

/**
 * 開著很佔資源的東西，只留最近用到的幾個。
 * 有人拿著（hold）的一律不關，所以可能暫時超過上限；只是問過（get）的，要安靜 quiet 毫秒之後才關。
 */
export class Shelf<T> {
  /** 依最近使用的順序，最舊的在前面。 */
  private kept = new Map<string, Kept<T>>();
  /** 不再給新的人用，等沒有人在用就關。 */
  private leaving = new Set<Kept<T>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private most: number, private close: (value: T) => void, private quiet = 0) {}

  /** make 收到的函式，在東西還有人用的時候呼叫，會重新計算安靜多久。 */
  get(id: string, make: (seen: () => void) => Promise<T>): Promise<T> { return this.ask(id, make).wait; }
  async hold(id: string, make: (seen: () => void) => Promise<T>): Promise<Held<T>> {
    const kept = this.ask(id, make);
    kept.users++;
    let held = true;
    const release = () => { if (!held) return; held = false; kept.users--; this.trim(); };
    try { return { value: await kept.wait, release }; } catch (e) { release(); throw e; }
  }
  drop(id: string): void {
    const kept = this.kept.get(id);
    if (!kept) return;
    this.kept.delete(id);
    this.leaving.add(kept);
    this.trim();
  }
  dropWhere(match: (id: string) => boolean): void { for (const id of [...this.kept.keys()]) if (match(id)) this.drop(id); }
  /** 全部放掉。force 是連有人拿著的也關，讓還在跑的工作停下來。 */
  clear(force = false): void {
    for (const k of this.kept.values()) this.leaving.add(k);
    this.kept.clear();
    for (const k of this.leaving) if (force || !k.users) this.end(k);
    if (!this.leaving.size) clearTimeout(this.timer);
  }

  private ask(id: string, make: (seen: () => void) => Promise<T>): Kept<T> {
    let kept = this.kept.get(id);
    if (kept) this.kept.delete(id);
    else {
      const made: Kept<T> = { wait: Promise.resolve() as Promise<T>, users: 0, touched: 0 };
      made.wait = make(() => { made.touched = performance.now(); });
      made.wait.catch(() => { if (this.kept.get(id) === made) this.kept.delete(id); this.leaving.delete(made); });
      kept = made;
    }
    kept.touched = performance.now();
    this.kept.set(id, kept);
    this.trim();
    return kept;
  }
  private end(k: Kept<T>): void { this.leaving.delete(k); void k.wait.then(this.close, () => {}); }
  private trim(): void {
    clearTimeout(this.timer);
    const now = performance.now();
    let over = this.kept.size - this.most;
    let soon = Infinity;
    const still = (k: Kept<T>) => { const left = this.quiet - (now - k.touched); if (left > 0) soon = Math.min(soon, left); return left > 0; };
    for (const [id, k] of this.kept) {
      if (over <= 0) break;
      if (k.users || still(k)) continue;
      this.kept.delete(id);
      this.end(k);
      over--;
    }
    for (const k of this.leaving) if (!k.users && !still(k)) this.end(k);
    // 剛用過的還不能關，到時候再看一次；沒有東西要關就不排。
    if (soon < Infinity) this.timer = setTimeout(() => this.trim(), soon + 1);
  }
}
