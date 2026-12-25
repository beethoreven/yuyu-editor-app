/** 改變速度但保持音調（WSOLA）：把聲音切成重疊的小段，找波形最接近的位置接起來。 */
export class Stretcher {
  private static readonly SIZE = 2048;
  private static readonly HOP = 1024;
  private static readonly SEARCH = 512;
  private input: Float32Array[];
  private tail: Float32Array[];
  private position = 0;
  private first = true;
  private readonly window: Float32Array;

  constructor(channels: number, private speed: number) {
    const { SIZE, HOP } = Stretcher;
    this.input = Array.from({ length: channels }, () => new Float32Array(0));
    this.tail = Array.from({ length: channels }, () => new Float32Array(HOP));
    this.window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  }

  push(chunk: Float32Array[]): Float32Array[] {
    this.input = this.input.map((old, c) => {
      const joined = new Float32Array(old.length + chunk[c].length);
      joined.set(old);
      joined.set(chunk[c], old.length);
      return joined;
    });
    return this.run();
  }
  /** 結束時補靜音，把剩下的擠出來。 */
  finish(): Float32Array[] {
    const pad = Stretcher.SIZE + Stretcher.SEARCH * 2;
    return this.push(this.input.map(() => new Float32Array(pad)));
  }

  private run(): Float32Array[] {
    const { SIZE, HOP, SEARCH } = Stretcher;
    const blocks: Float32Array[][] = this.input.map(() => []);
    while (Math.round(this.position) + SEARCH + SIZE <= this.input[0].length) {
      const target = Math.round(this.position);
      const at = this.first ? target : this.best(target);
      this.input.forEach((data, c) => {
        const out = new Float32Array(HOP);
        for (let i = 0; i < HOP; i++) {
          out[i] = this.first ? data[at + i] : this.tail[c][i] + data[at + i] * this.window[i];
          this.tail[c][i] = data[at + HOP + i] * this.window[HOP + i];
        }
        blocks[c].push(out);
      });
      this.first = false;
      this.position += HOP * this.speed;
    }
    const drop = Math.min(this.input[0].length, Math.max(0, Math.floor(this.position) - SEARCH));
    this.input = this.input.map((d) => d.slice(drop));
    this.position -= drop;
    return blocks.map((list) => {
      const out = new Float32Array(list.length * HOP);
      list.forEach((b, i) => out.set(b, i * HOP));
      return out;
    });
  }

  private best(target: number): number {
    const { HOP, SEARCH } = Stretcher;
    const [data, tail] = [this.input[0], this.tail[0]];
    let [found, score] = [target, -Infinity];
    const test = (from: number, to: number, step: number, stride: number) => {
      for (let o = from; o <= to; o += step) {
        const at = target + o;
        if (at < 0) continue;
        let [cross, energy] = [0, 1e-6];
        for (let i = 0; i < HOP; i += stride) { cross += tail[i] * data[at + i]; energy += data[at + i] ** 2; }
        const s = cross / Math.sqrt(energy);
        if (s > score) { score = s; found = at; }
      }
    };
    test(-SEARCH, SEARCH, 8, 8);
    const near = found - target;
    score = -Infinity;
    test(Math.max(-SEARCH, near - 8), Math.min(SEARCH, near + 8), 1, 4);
    return found;
  }
}
