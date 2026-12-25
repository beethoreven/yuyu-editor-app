import { AudioBufferSink } from 'mediabunny';
import { type Clip, type Micros, type Project, SECOND } from '../core/model';
import { SPEECH_RATE } from '../core/speech';
import { clipDuration, layout, totalDuration } from '../core/timeline';
import type { MediaPool } from './frames';
import { Stretcher } from './stretch';

export interface SoundPiece { clip: Clip; start: Micros; duration: Micros; fadeIn: Micros; fadeOut: Micros }

/** 整支影片會發出聲音的每一段。轉場重疊的地方自動交叉淡化。 */
export function soundPieces(p: Project): SoundPiece[] {
  const total = totalDuration(p);
  const audible = (c: Clip) => !c.muted && c.volume > 0 && !c.reverse && c.freezeAt === undefined && p.media[c.mediaId]?.hasAudio;
  const pieces: SoundPiece[] = [];
  const slots = layout(p.clips);
  if (p.originalSound) slots.forEach((s, i) => {
    if (audible(s.clip)) pieces.push({
      clip: s.clip, start: s.start, duration: s.end - s.start,
      fadeIn: Math.max(s.clip.fadeIn, slots[i - 1]?.transition ?? 0), fadeOut: Math.max(s.clip.fadeOut, s.transition),
    });
  });
  for (const i of p.items) {
    if (i.type !== 'music' && i.type !== 'voice' && i.type !== 'overlay') continue;
    const duration = Math.min(i.duration, clipDuration(i.clip), total - i.start);
    if (audible(i.clip) && duration > 0) pieces.push({ clip: i.clip, start: i.start, duration, fadeIn: i.clip.fadeIn, fadeOut: i.clip.fadeOut });
  }
  return pieces;
}

export function gainAt(s: SoundPiece, local: Micros): number {
  const up = s.fadeIn ? local / s.fadeIn : 1;
  const down = s.fadeOut ? (s.duration - local) / s.fadeOut : 1;
  return s.clip.volume * Math.max(0, Math.min(1, up, down));
}

/** 逐塊產生要播放的聲音；offset 是這一塊在片段裡的位置（秒）。 */
async function* chunks(pool: MediaPool, p: Project, s: SoundPiece, from: number, to: number): AsyncGenerator<{ buffer: AudioBuffer; offset: number; rate: number }> {
  const { audio, offset: base } = await pool.video(p.media[s.clip.mediaId]);
  if (!audio) return;
  const { speed } = s.clip;
  const origin = base + s.clip.in / SECOND;
  const [a, b] = [origin + from * speed, origin + to * speed];
  const source = new AudioBufferSink(audio).buffers(a, b);
  if (speed === 1 || !s.clip.keepPitch) {
    for await (const { buffer, timestamp } of source) yield { buffer, offset: (timestamp - origin) / speed, rate: speed };
    return;
  }
  let stretcher: Stretcher | undefined;
  let at = from;
  let rate = 48000;
  let skip = 0;
  const wrap = (data: Float32Array[]) => {
    const length = data[0].length;
    if (!length) return undefined;
    const buffer = new AudioBuffer({ length, numberOfChannels: data.length, sampleRate: rate });
    data.forEach((d, c) => buffer.copyToChannel(d as Float32Array<ArrayBuffer>, c));
    const chunk = { buffer, offset: at, rate: 1 };
    at += length / rate;
    return chunk;
  };
  for await (const { buffer, timestamp } of source) {
    if (!stretcher) {
      stretcher = new Stretcher(buffer.numberOfChannels, speed);
      rate = buffer.sampleRate;
      skip = Math.max(0, Math.round((a - timestamp) * rate));
      at = from + Math.max(0, timestamp - a) / speed;
    }
    const data = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice(skip));
    skip = 0;
    const chunk = data[0].length ? wrap(stretcher.push(data)) : undefined;
    if (chunk) yield chunk;
  }
  const last = stretcher && wrap(stretcher.finish());
  if (last) yield last;
}

type Chunk = { buffer: AudioBuffer; offset: number; rate: number };
/** 分段輸出時，每個片段的解碼和變速要接著上一段繼續，重新開始的話接縫會有雜音。 */
type Carry = Map<Clip, { source: AsyncGenerator<Chunk>; waiting: Chunk[]; ended: boolean }>;
async function* carried(carry: Carry, pool: MediaPool, p: Project, s: SoundPiece, until: number): AsyncGenerator<Chunk> {
  let state = carry.get(s.clip);
  if (!state) carry.set(s.clip, (state = { source: chunks(pool, p, s, 0, s.duration / SECOND), waiting: [], ended: false }));
  const keep: Chunk[] = [];
  const end = (c: Chunk) => c.offset + c.buffer.duration / c.rate;
  for (const c of state.waiting) { if (end(c) > until) keep.push(c); if (c.offset < until) yield c; }
  while (!state.ended && !keep.some((c) => c.offset >= until)) {
    const next = await state.source.next();
    if (next.done) { state.ended = true; break; }
    if (end(next.value) > until) keep.push(next.value);
    if (next.value.offset < until) yield next.value;
  }
  state.waiting = keep;
}

/**
 * 把 [from, to) 的聲音排進 ctx；時間軸的 from 對應 ctx 的 base 秒。
 * wait 讓即時播放可以邊播邊解碼，回傳 false 就停止。
 */
async function schedule(
  ctx: BaseAudioContext, out: AudioNode, pool: MediaPool, p: Project, from: Micros, to: Micros, base: number,
  wait?: (when: number) => Promise<boolean>, carry?: Carry,
): Promise<void> {
  await Promise.all(soundPieces(p).map(async (s) => {
    const begin = Math.max(from, s.start);
    const end = Math.min(to, s.start + s.duration);
    if (end <= begin) return;
    const time = (local: Micros) => base + (s.start + local - from) / SECOND;
    if (wait && !(await wait(time(begin - s.start)))) return;
    const gain = ctx.createGain();
    gain.connect(out);
    const [first, last] = [begin - s.start, end - s.start];
    gain.gain.setValueAtTime(gainAt(s, first), Math.max(0, time(first)));
    for (const point of [s.fadeIn, s.duration - s.fadeOut, last].sort((x, y) => x - y))
      if (point > first && point <= last) gain.gain.linearRampToValueAtTime(gainAt(s, point), time(point));
    for await (const { buffer, offset, rate } of carry ? carried(carry, pool, p, s, last / SECOND) : chunks(pool, p, s, first / SECOND, last / SECOND)) {
      const when = time(offset * SECOND);
      if (wait && !(await wait(when))) return;
      // 這一塊比範圍早開始，或解碼來不及時，跳過已經過去的部分。
      const earliest = Math.max(time(first), wait ? ctx.currentTime : 0);
      const late = Math.max(0, earliest - when);
      const length = buffer.duration / rate;
      const finish = Math.min(when + length, time(last));
      if (late >= length || finish <= when + late) continue;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.playbackRate.value = rate;
      node.connect(gain);
      node.start(when + late, late * rate, (finish - when - late) * rate);
    }
  }));
}

/** 播放用的聲音，同時是畫面的時鐘。 */
export class LiveAudio {
  private ctx = new AudioContext({ latencyHint: 'playback' });
  private run: { out: GainNode; stopped: boolean } | undefined;
  private origin = 0;
  private from: Micros = 0;
  constructor(private pool: MediaPool, private onError: (e: unknown) => void) {}

  async start(p: Project, from: Micros): Promise<void> {
    this.stop();
    // 先登記再等，連續呼叫或等待中按暫停時，才停得掉這一次。
    const run = { out: this.ctx.createGain(), stopped: false };
    run.out.connect(this.ctx.destination);
    this.run = run;
    this.origin = Infinity;
    this.from = from;
    await this.ctx.resume();
    if (run.stopped) return;
    this.origin = this.ctx.currentTime + 0.12;
    const wait = async (when: number) => {
      while (!run.stopped && when > this.ctx.currentTime + 1.5) await new Promise((r) => setTimeout(r, 100));
      return !run.stopped;
    };
    schedule(this.ctx, run.out, this.pool, p, from, totalDuration(p), this.origin, wait).catch(this.onError);
  }
  /** 現在聽到的位置；扣掉輸出延遲，用藍牙耳機時畫面才對得上。 */
  now(): Micros {
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0) - this.origin;
    return this.from + Math.max(0, Math.round(heard * SECOND));
  }
  stop(): void {
    if (!this.run) return;
    this.run.stopped = true;
    this.run.out.disconnect();
    this.run = undefined;
  }
  dispose(): void { this.stop(); void this.ctx.close(); }
}

/** 輸出用：一次算一小段，長影片也不會佔滿記憶體。 */
export async function* renderAudio(pool: MediaPool, p: Project, seconds = 10, channels = 2, RATE = 48000): AsyncGenerator<AudioBuffer> {
  const total = totalDuration(p);
  const carry: Carry = new Map();
  for (let from = 0; from < total; from += seconds * SECOND) {
    const to = Math.min(total, from + seconds * SECOND);
    const ctx = new OfflineAudioContext(channels, Math.max(1, Math.round(((to - from) / SECOND) * RATE)), RATE);
    await schedule(ctx, ctx.destination, pool, p, from, to, 0, undefined, carry);
    yield await ctx.startRendering();
  }
}

/** 只留下會有人說話的聲音，音量拉回正常。時間和時間軸一致。 */
export function speechOnly(p: Project): Project {
  const plain = (c: Clip): Clip => ({ ...c, volume: 1, fadeIn: 0, fadeOut: 0 });
  return { ...p, clips: p.clips.map(plain), items: p.items.filter((i) => i.type === 'voice') };
}
/** 取出 16kHz 單聲道的說話聲。 */
export async function* extractSpeech(pool: MediaPool, p: Project, onProgress: (ratio: number) => void = () => {}): AsyncGenerator<Int16Array> {
  const only = speechOnly(p);
  const total = (totalDuration(only) / SECOND) * SPEECH_RATE;
  let done = 0;
  for await (const buffer of renderAudio(pool, only, 30, 1, SPEECH_RATE)) {
    const data = buffer.getChannelData(0);
    yield Int16Array.from(data, (v) => Math.max(-1, Math.min(1, v)) * 32767);
    done += data.length;
    onProgress(Math.min(1, done / total));
  }
}
