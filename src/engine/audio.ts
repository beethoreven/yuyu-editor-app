import { AudioBufferSink } from 'mediabunny';
import { type Clip, type Micros, type Project, SECOND } from '../core/model';
import { speechOnly } from '../core/sound';
import { SPEECH_RATE } from '../core/speech';
import { clipDuration, layout, totalDuration } from '../core/timeline';
import type { MediaPool, OpenVideo } from './frames';
import { Stretcher } from './stretch';

export interface SoundPiece { clip: Clip; start: Micros; duration: Micros; fadeIn: Micros; fadeOut: Micros }

/** 整支影片會發出聲音的每一段。轉場重疊的地方自動交叉淡化。silent 是音量拉到 0 的也算。 */
export function soundPieces(p: Project, silent = false): SoundPiece[] {
  const total = totalDuration(p);
  const audible = (c: Clip) => !c.muted && (silent || c.volume > 0) && !c.reverse && c.freezeAt === undefined && p.media[c.mediaId]?.hasAudio;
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

type Chunk = { buffer: AudioBuffer; offset: number; rate: number };
/** 逐塊產生要播放的聲音；offset 是這一塊在片段裡的位置（秒）。 */
async function* chunks(pool: MediaPool, p: Project, s: SoundPiece, from: number, to: number): AsyncGenerator<Chunk> {
  // 一段聲音可能要讀好幾分鐘，途中不能讓檔案被關掉。
  const held = await pool.holdVideo(p.media[s.clip.mediaId]);
  try { yield* decoded(held.value, s, from, to); } finally { held.release(); }
}
async function* decoded({ audio, offset: base }: OpenVideo, s: SoundPiece, from: number, to: number): AsyncGenerator<Chunk> {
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

/** 一段聲音要放的範圍，和片段裡的位置（微秒）對應到 ctx 的第幾秒。 */
interface Span { first: Micros; last: Micros; time(local: Micros): number }

/** after 之後的音量照淡入淡出走。 */
function ramps(gain: AudioParam, s: SoundPiece, { last, time }: Span, after: Micros): void {
  for (const point of [s.fadeIn, s.duration - s.fadeOut, last].sort((x, y) => x - y))
    if (point > after && point <= last) gain.linearRampToValueAtTime(gainAt(s, point), time(point));
}
function shape(gain: AudioParam, s: SoundPiece, span: Span): void {
  gain.setValueAtTime(gainAt(s, span.first), Math.max(0, span.time(span.first)));
  ramps(gain, s, span, span.first);
}

/** 把一塊一塊的聲音排進 ctx。wait 讓即時播放可以邊播邊解碼，回傳 false 就停止。 */
async function schedule(ctx: BaseAudioContext, out: AudioNode, source: AsyncGenerator<Chunk>, { first, last, time }: Span, wait?: (when: number) => Promise<boolean>): Promise<void> {
  for await (const { buffer, offset, rate } of source) {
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
    node.connect(out);
    node.start(when + late, late * rate, (finish - when - late) * rate);
  }
}

/** 提前多少秒把聲音排好。 */
const AHEAD = 1.5;
/** 停止播放多久之後讓聲音引擎休息；馬上關的話，連續播放、暫停時每次都要等它醒來。 */
const REST = 3000;

/** 等聲音的時鐘走到某一刻。大家共用一個計時器，段落再多也不會一直醒來看時間。 */
class Alarm {
  private waiting = new Set<{ when: number; ring(): void }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due = Infinity;
  constructor(private ctx: BaseAudioContext) {}
  until(when: number): Promise<void> {
    if (when <= this.ctx.currentTime) return Promise.resolve();
    return new Promise((ring) => { this.waiting.add({ when, ring }); if (when < this.due) this.set(when); });
  }
  private set(when: number): void {
    clearTimeout(this.timer);
    this.due = when;
    if (when === Infinity) return;
    // 聲音的時鐘一次跳一小格，多睡一點點，醒來時才真的到了；它和電腦的時鐘不完全一樣快，所以最多睡一秒就再對一次。
    this.timer = setTimeout(() => {
      for (const w of this.waiting) if (w.when <= this.ctx.currentTime) { this.waiting.delete(w); w.ring(); }
      this.set([...this.waiting].reduce((m, w) => Math.min(m, w.when), Infinity));
    }, Math.min(1000, Math.max(0, (when - this.ctx.currentTime) * 1000) + 50));
  }
  /** 停止播放時把大家都叫醒，讓他們自己結束。 */
  stop(): void {
    this.set(Infinity);
    for (const w of this.waiting) w.ring();
    this.waiting.clear();
  }
}

/** 正在放的一段。span 是音量已經排好的範圍，還沒輪到的沒有。 */
interface Voice { piece: SoundPiece; out: GainNode; span?: Span; stopped: boolean }
interface Run { project: Project; out: GainNode; alarm: Alarm; voices: Map<string, Voice>; stopped: boolean }

/** 除了音量以外，會影響這一段聽起來怎樣的所有東西。 */
function soundOf(p: Project, { clip: c, start, duration }: SoundPiece): string {
  return JSON.stringify([c.id, c.mediaId, p.media[c.mediaId].location, c.in, c.speed, c.keepPitch, start, duration]);
}

/** 播放用的聲音，同時是畫面的時鐘。 */
export class LiveAudio {
  private ctx = new AudioContext({ latencyHint: 'playback' });
  private run: Run | undefined;
  private origin = Infinity;
  private from: Micros = 0;
  private resting: ReturnType<typeof setTimeout> | undefined;
  constructor(private pool: MediaPool, private onError: (e: unknown) => void) { this.rest(); }

  /** 沒有在播放時，不讓聲音引擎一直空轉耗電。 */
  private rest(): void { void this.ctx.suspend().catch(() => {}); }

  async start(p: Project, from: Micros): Promise<void> {
    this.stop();
    clearTimeout(this.resting);
    // 先登記再等，連續呼叫或等待中按暫停時，才停得掉這一次。
    const run: Run = { project: p, out: this.ctx.createGain(), alarm: new Alarm(this.ctx), voices: new Map(), stopped: false };
    run.out.connect(this.ctx.destination);
    this.run = run;
    this.origin = Infinity;
    this.from = from;
    try { await this.ctx.resume(); } catch (e) { if (this.run === run) this.stop(); throw e; }
    if (run.stopped) return;
    this.origin = this.ctx.currentTime + 0.12;
    this.follow(run);
  }
  /**
   * 播放中改了專案。時鐘不動，聲音沒變的那幾段繼續放，只有變了的才重來，
   * 所以改字幕不會斷音，拖滑桿時也聽得到結果。
   */
  update(p: Project): void {
    if (!this.run) return;
    this.run.project = p;
    // 還在等聲音引擎醒來時，等一下開始就會用新的。
    if (this.origin < Infinity) this.follow(this.run);
  }
  private follow(run: Run): void {
    const pieces = new Map(soundPieces(run.project, true).map((s) => [soundOf(run.project, s), s]));
    for (const [key, v] of run.voices) {
      const piece = pieces.get(key);
      if (piece) this.loudness(v, piece);
      else { v.stopped = true; v.out.disconnect(); run.voices.delete(key); }
    }
    for (const [key, piece] of pieces) if (!run.voices.has(key) && piece.clip.volume > 0) this.voice(run, key, piece);
  }
  private voice(run: Run, key: string, piece: SoundPiece): void {
    const at = this.from + Math.max(0, Math.round((this.ctx.currentTime - this.origin) * SECOND));
    const span: Span = {
      first: Math.max(at, piece.start) - piece.start, last: piece.duration,
      time: ((origin, from) => (local: Micros) => origin + (piece.start + local - from) / SECOND)(this.origin, this.from),
    };
    if (span.last <= span.first) return;
    const v: Voice = { piece, out: this.ctx.createGain(), stopped: false };
    v.out.connect(run.out);
    run.voices.set(key, v);
    const going = () => !run.stopped && !v.stopped;
    const wait = async (when: number) => { if (going()) await run.alarm.until(when - AHEAD); return going(); };
    void (async () => {
      if (!(await wait(span.time(span.first)))) return;
      // 等的時候音量可能改過，用最新的。
      shape(v.out.gain, v.piece, span);
      v.span = span;
      await schedule(this.ctx, v.out, chunks(this.pool, run.project, v.piece, span.first / SECOND, span.last / SECOND), span, wait);
    })().catch((e) => { if (going()) this.onError(e); });
  }
  /** 只改音量和淡入淡出，聲音不中斷。 */
  private loudness(v: Voice, piece: SoundPiece): void {
    const { piece: old, span } = v;
    v.piece = piece;
    if (!span || (old.clip.volume === piece.clip.volume && old.fadeIn === piece.fadeIn && old.fadeOut === piece.fadeOut)) return;
    const { gain } = v.out;
    const begin = span.time(span.first);
    const now = this.ctx.currentTime;
    gain.cancelScheduledValues(Math.max(now, begin));
    if (now <= begin) { shape(gain, piece, span); return; }
    const local = span.first + (now - begin) * SECOND;
    // 花 20 毫秒變過去，直接跳過去會有爆音。
    const soon = local + SECOND / 50;
    gain.setValueAtTime(gainAt(old, local), now);
    gain.linearRampToValueAtTime(gainAt(piece, soon), span.time(soon));
    ramps(gain, piece, span, soon);
  }
  /** 現在聽到的位置；扣掉輸出延遲，用藍牙耳機時畫面才對得上。 */
  now(): Micros {
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0) - this.origin;
    return this.from + Math.max(0, Math.round(heard * SECOND));
  }
  stop(): void {
    const { run } = this;
    if (!run) return;
    this.run = undefined;
    run.stopped = true;
    run.out.disconnect();
    run.alarm.stop();
    clearTimeout(this.resting);
    this.resting = setTimeout(() => { if (!this.run) this.rest(); }, REST);
  }
  dispose(): void { this.stop(); clearTimeout(this.resting); void this.ctx.close().catch(() => {}); }
}

/** 輸出用：一次算一小段，長影片也不會佔滿記憶體。 */
export async function* renderAudio(pool: MediaPool, p: Project, seconds = 10, channels = 2, RATE = 48000): AsyncGenerator<AudioBuffer> {
  const total = totalDuration(p);
  const pieces = soundPieces(p);
  const carry: Carry = new Map();
  try {
    for (let from = 0; from < total; from += seconds * SECOND) {
      const to = Math.min(total, from + seconds * SECOND);
      const ctx = new OfflineAudioContext(channels, Math.max(1, Math.round(((to - from) / SECOND) * RATE)), RATE);
      await Promise.all(pieces.map(async (s) => {
        const [begin, end] = [Math.max(from, s.start), Math.min(to, s.start + s.duration)];
        if (end <= begin) return;
        const span: Span = { first: begin - s.start, last: end - s.start, time: (local) => (s.start + local - from) / SECOND };
        const out = ctx.createGain();
        out.connect(ctx.destination);
        shape(out.gain, s, span);
        await schedule(ctx, out, carried(carry, pool, p, s, span.last / SECOND), span);
      }));
      yield await ctx.startRendering();
    }
  } finally {
    // 中途停下來時，還沒讀完的要收掉，不然檔案一直開著。
    for (const { source } of carry.values()) void source.return(undefined).catch(() => {});
  }
}

/** 取出 16kHz 單聲道的說話聲。keep 是要聽哪幾種聲音，見 soundSources。 */
export async function* extractSpeech(pool: MediaPool, p: Project, onProgress: (ratio: number) => void = () => {}, keep?: string[]): AsyncGenerator<Int16Array> {
  const only = speechOnly(p, keep);
  const total = (totalDuration(only) / SECOND) * SPEECH_RATE;
  let done = 0;
  for await (const buffer of renderAudio(pool, only, 30, 1, SPEECH_RATE)) {
    const data = buffer.getChannelData(0);
    yield Int16Array.from(data, (v) => Math.max(-1, Math.min(1, v)) * 32767);
    done += data.length;
    onProgress(Math.min(1, done / total));
  }
}
