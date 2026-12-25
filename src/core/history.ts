/** 復原與重做。狀態不可變，所以每一步只留一個參照。 */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private tag: string | undefined;
  private listeners = new Set<() => void>();
  constructor(private present: T, private limit = 300) {}

  get current(): T { return this.present; }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  /** 同一個 tag 連續更新只算一步，拖滑桿時不會塞滿復原紀錄；放開時呼叫 settle。 */
  push(next: T, tag?: string): void {
    if (next === this.present) return;
    if (!tag || tag !== this.tag) {
      this.past.push(this.present);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.tag = tag;
    this.present = next;
    this.future = [];
    this.emit();
  }
  settle(): void { this.tag = undefined; }
  undo(): void { this.step(this.past, this.future); }
  redo(): void { this.step(this.future, this.past); }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private step(from: T[], to: T[]): void {
    if (!from.length) return;
    to.push(this.present);
    this.present = from.pop()!;
    this.tag = undefined;
    this.emit();
  }
  private emit(): void { for (const l of this.listeners) l(); }
}
