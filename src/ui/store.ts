import { createContext, useContext, useSyncExternalStore } from 'react';
import { Autosaver } from '../core/autosave';
import { Made } from '../core/made';
import { History } from '../core/history';
import type { Anchor, CaptionItem, CaptionTrack, Clip, Item, Media, Project } from '../core/model';
import { linkedSound } from '../core/sound';
import { type Slot, layout, updateClip } from '../core/timeline';
import { addCaptionTrack, arrange, captionTrackOf, captionTracks, captionsIn, isVisual, newCaptionTrack } from '../core/tracks';
import { MediaPool } from '../engine/frames';
import { Player } from '../engine/player';
import type { FileWriter } from '../engine/exporter';
import type { Platform } from '../platform/platform';
import { Signal } from './signal';
import { Thumbs } from './thumbs';

/** points 是相對畫面的 0 到 1，width 相對畫面短邊。 */
export interface Stroke { color: string; width: number; points: { x: number; y: number }[] }
/** sound 是還跟著影片的聲音，id 是那個影片片段的。 */
export type Selection = { type: 'clip' | 'item' | 'transition' | 'sound'; id: string } | undefined;
export type DialogName = 'export' | 'recognize' | 'settings' | 'silence' | 'captionTarget' | undefined;
export type PanelName =
  | 'more' | 'speed' | 'volume' | 'filter' | 'adjust' | 'animate' | 'transition' | 'text' | 'captions' | 'captionStyle' | 'effects' | 'canvas' | 'layer' | 'stickers' | 'sounds' | 'record' | 'themes' | 'keyframes' | 'cutout' | 'beauty' | 'doodle' | 'cover' | 'enhance' | 'position' | undefined;

/** 聽寫、AI 校對、編修。 */
export type CaptionStep = 'listen' | 'proofread' | 'edit';

/** 輸出、聽寫這類要在對話框裡等的工作。 */
export interface Task { kind: 'export' | 'recognize'; step: string; ratio: number; left?: number; cancel(): void }

/** 一個開著的專案：內容、復原紀錄、選取、播放器和自動儲存。 */
export class Editor {
  readonly history: History<Project>;
  readonly pool: MediaPool;
  readonly thumbs: Thumbs;
  private saver: Autosaver;
  player: Player | undefined;
  selection: Selection;
  panel: PanelName;
  dialog: DialogName;
  /** 畫面上方的提示，只有提示自己要看。 */
  readonly message = new Signal<{ text: string; action?: { label: string; run(): void } } | undefined>(undefined);
  /** 背景處理，一次一件。進度變得很頻繁，另外放在 progress。 */
  job: { title: string; cancel(): void } | undefined;
  readonly progress = new Signal(0);
  /** 正在輸出或聽寫，關掉對話框也還在。 */
  readonly task = new Signal<Task | undefined>(undefined);
  /** 打開時就有封面了。 */
  covered = false;
  /** 關掉之後，晚到的結果不能再改專案，也不能再存檔。 */
  closed = false;
  /** 關掉之前要等它做完的事，例如正在收尾的錄音。 */
  private waiting = new Set<Promise<unknown>>();
  hold = <T>(p: Promise<T>): Promise<T> => { this.waiting.add(p); void p.finally(() => this.waiting.delete(p)).catch(() => {}); return p; };
  /** 錄音中的話，停下來並把錄到的存好。 */
  stopRecording: (() => void) | undefined;
  /** 塗鴉中的筆畫，和螢幕大小無關。 */
  doodle: { color: string; width: number; strokes: Stroke[] } = { color: '#ffb185', width: 0.015, strokes: [] };
  setDoodle = (change: Partial<Editor['doodle']>): void => { this.doodle = { ...this.doodle, ...change }; this.emit(); };
  /** 有沒有填 Claude 金鑰；還沒查到時是 undefined。 */
  hasKey: boolean | undefined;
  checkKey = async (): Promise<void> => { this.hasKey = await this.platform.claude.hasKey(); this.emit(); };
  /** 做字幕的階段；沒指定時依目前的進度決定，見 stepOf。 */
  captionStep: CaptionStep | undefined;
  showCaptions = (step?: CaptionStep): void => { this.captionStep = step; this.show('captions'); };
  /** 目前在編修、校對、匯出的是哪一組字幕。 */
  private groupId: string | undefined;
  get group(): CaptionTrack {
    const all = captionTracks(this.project);
    return all.find((t) => t.id === this.groupId) ?? all.find((t) => captionsIn(this.project, t.id).length) ?? all[0];
  }
  setGroup = (id: string): void => { this.groupId = id; this.emit(); };
  /** 等使用者決定要放到哪一組的字幕。 */
  incoming: { name: string; captions: CaptionItem[] } | undefined;
  /** 文字、貼紙和畫中畫的坐標從哪一點量；字幕每一組自己記。 */
  anchor: Anchor = 'topleft';
  setAnchor = (anchor: Anchor): void => { this.anchor = anchor; this.emit(); };
  /** 校對建議裡目前選了哪個改法，關掉面板再回來還在。 */
  picks: Record<string, string> = {};
  setPicks = (picks: Record<string, string>): void => { this.picks = picks; this.emit(); };
  private version = 0;
  private listeners = new Set<() => void>();
  private messageTimer: ReturnType<typeof setTimeout> | undefined;

  /** 做出不要了可以重做的檔案。先登記，之後沒有地方在用時才清得掉。 */
  make = async (name: string, data: Blob): Promise<string> => { await (await this.made).add(name); return this.platform.store(this.id, name, data); };
  makeSlowly = async (name: string): Promise<{ location: string; writer: FileWriter }> => { await (await this.made).add(name); return { location: `project:${name}`, writer: await this.platform.place(this.id, name) }; };

  constructor(readonly id: string, project: Project, readonly platform: Platform, private readonly made: Made | Promise<Made> = Made.load(platform.folder(id))) {
    this.history = new History(arrange(captionTracks(project).length ? project : addCaptionTrack(project, newCaptionTrack('字幕 1'))));
    this.pool = new MediaPool((m: Media) => platform.open(id, m.location));
    this.thumbs = new Thumbs(this.pool);
    this.saver = new Autosaver(platform.folder(id), (e) => this.say(`沒有存成功：${(e as Error).message}`));
    this.history.subscribe(() => {
      const p = this.history.current;
      this.player?.setProject(p);
      this.saver.schedule(p);
      // 選到的東西不見了就取消選取。這裡是在通知途中，不能用 select：它會先收尾拖曳。
      if (this.selection && !this.find(this.selection)) { this.selection = undefined; this.panel = undefined; }
      if (this.marked.size) this.marked = new Set(p.items.filter((i) => this.marked.has(i.id)).map((i) => i.id));
      this.emit();
    });
  }

  get project(): Project { return this.history.current; }

  attach(canvas: HTMLCanvasElement): () => void {
    const player = new Player(canvas, this.pool, this.project, this.fail);
    player.onPlaying = (on) => this.platform.awake(on, true);
    const watch = this.platform.onBackground((hidden) => { player.setVisible(!hidden); if (hidden && this.platform.kind === 'android') player.pause(); });
    this.player = player;
    player.stage.onBroken = () => this.emit();
    this.emit();
    return () => { watch(); player.dispose(); if (this.player === player) this.player = undefined; };
  }

  private drag: { tag: string; base: Project; last: Project } | undefined;
  /**
   * 所有編輯都走這裡。tag 相同的連續改動合成一步復原，而且每次都從開始時的內容重算，
   * 拖過頭再拖回來才不會把經過的字幕弄丟。中途有別的改動進來（例如去背完成）就換新的起點。
   */
  edit = (change: (p: Project) => Project, tag?: string): void => {
    if (this.closed) return;
    try {
      const same = tag && this.drag?.tag === tag && this.drag.last === this.project;
      const base = same ? this.drag!.base : this.project;
      const changed = change(base);
      if (changed === base && !same) return;
      let next = { ...changed, modifiedAt: new Date().toISOString() };
      // 拖曳途中先不換軌道，放開才安排（見 settle），不然拖到一半東西會跳走。
      if (!tag || next.items.some((i) => isVisual(i) && !i.track)) next = arrange(next, base);
      this.drag = tag ? { tag, base, last: next } : undefined;
      // 提示上的「復原」只退提示說的那一步，之後又改了別的就收掉。
      if (this.message.value?.action && !same) this.hush();
      this.history.push(next, tag);
    } catch (e) { this.fail(e); }
  };
  settle = (): void => {
    const d = this.drag;
    if (d && d.last === this.project) this.history.push(arrange(d.last, d.base), d.tag);
    this.drag = undefined;
    this.history.settle();
  };

  select = (selection: Selection, panel?: PanelName): void => {
    this.settle();
    this.selection = selection;
    if (this.item?.type === 'caption') this.groupId = captionTrackOf(this.project, this.item)?.id;
    this.panel = panel;
    this.marked = new Set();
    this.emit();
  };
  /** 一次選了好幾個字幕、文字、貼紙或聲音；只選一個時走 selection。 */
  marked: ReadonlySet<string> = new Set();
  mark = (ids: Iterable<string>): void => {
    this.marked = new Set(ids);
    if (this.marked.size) this.selection = undefined;
    const groups = new Set(this.project.items.filter((i) => this.marked.has(i.id) && i.type === 'caption').map((i) => captionTrackOf(this.project, i as CaptionItem)?.id));
    if (groups.size === 1) [this.groupId] = groups;
    this.emit();
  };
  show = (panel: PanelName): void => { this.panel = panel; this.settle(); this.emit(); };

  openDialog = (dialog: DialogName): void => { this.player?.pause(); this.dialog = dialog; this.emit(); };

  private find(s: NonNullable<Selection>): unknown {
    if (s.type === 'sound') return linkedSound(this.project, s.id);
    return s.type === 'item' ? this.project.items.find((i) => i.id === s.id) : this.project.clips.find((c) => c.id === s.id);
  }
  get item(): Item | undefined { return this.selection?.type === 'item' ? this.project.items.find((i) => i.id === this.selection!.id) : undefined; }
  get slot(): Slot | undefined { return this.selection?.type === 'clip' ? layout(this.project.clips).find((s) => s.clip.id === this.selection!.id) : undefined; }
  /** 選到的影片或聲音片段，不管它在哪一軌。 */
  get clip(): Clip | undefined {
    if (this.selection?.type === 'clip') return this.project.clips.find((c) => c.id === this.selection!.id);
    if (this.selection?.type === 'sound') return linkedSound(this.project, this.selection.id)?.clip;
    const item = this.item;
    return item && 'clip' in item ? item.clip : undefined;
  }
  editClip = (change: Partial<Clip>, tag?: string): void => {
    const s = this.selection;
    if (s && s.type !== 'item' && this.project.clips.some((c) => c.id === s.id)) this.edit((p) => updateClip(p, s.id, change), tag);
    else if (s?.type === 'sound') this.edit((p) => ({ ...p, items: p.items.map((i) => (i.type === 'overlay' && i.clip.id === s.id ? { ...i, clip: { ...i.clip, ...change } } : i)) }), tag);
    else if (s) this.editItem((i) => {
      if (!('clip' in i)) return i;
      const clip = { ...i.clip, ...change };
      return { ...i, clip, duration: Math.round((clip.out - clip.in) / clip.speed) };
    }, tag);
  };
  editItem = (change: (i: Item) => Item, tag?: string, id = this.selection?.id): void =>
    this.edit((p) => ({ ...p, items: p.items.map((i) => (i.id === id ? change(i) : i)) }), tag);

  /** 在背景跑一件費時的工作；使用者取消時安靜結束。 */
  work = (title: string, run: (progress: (r: number) => void, signal: AbortSignal) => Promise<void>): Promise<void> => {
    if (this.closed) return Promise.resolve();
    if (this.job) { this.say('還有一件工作在處理，等它做完再試'); return Promise.resolve(); }
    if (this.platform.kind === 'android') this.say('處理時可以繼續剪，但請不要離開 App，可能會中斷');
    return this.hold(this.runJob(title, run));
  };
  private async runJob(title: string, run: Parameters<Editor['work']>[1]): Promise<void> {
    const control = new AbortController();
    this.job = { title, cancel: () => control.abort() };
    this.progress.set(0);
    this.emit();
    this.platform.awake(true);
    let shown = 0;
    try {
      await run((ratio) => { const now = performance.now(); if (now - shown > 150) { shown = now; this.progress.set(ratio); } }, control.signal);
    } catch (e) { if (!control.signal.aborted) this.fail(e); } finally { this.platform.awake(false); this.job = undefined; this.emit(); }
  }

  say = (text: string, action?: { label: string; run(): void }): void => {
    if (this.closed) return;
    clearTimeout(this.messageTimer);
    // 按一次就收掉，連按才不會多退一步。
    this.message.set({ text, action: action && { label: action.label, run: () => { this.hush(); action.run(); } } });
    this.messageTimer = setTimeout(this.hush, action ? 8000 : 4000);
  };
  private hush = (): void => { clearTimeout(this.messageTimer); this.message.set(undefined); };
  fail = (e: unknown): void => {
    console.error(e);
    const text = (e as Error)?.message ?? String(e);
    this.platform.log(text);
    this.say(text);
  };

  /** 離開前要不要先問：回傳正在做的事，沒有就是 undefined。 */
  get unfinished(): string | undefined {
    return this.stopRecording ? '正在錄旁白' : this.task.value ? (this.task.value.kind === 'export' ? '影片還在輸出' : '字幕還在聽寫') : this.job?.title;
  }

  /** 回傳 false 代表還有內容沒存成功。 */
  flush = (): Promise<boolean> => this.saver.flush();
  /** 停下所有還在做的事，等它們真的結束再存最後一次。回傳 false 代表沒存成功，這時專案還開著。 */
  async finish(): Promise<boolean> {
    this.stopRecording?.();
    this.job?.cancel();
    this.task.value?.cancel();
    while (this.waiting.size) await Promise.allSettled([...this.waiting]);
    return this.flush();
  }
  /** 真的關掉。沒存成功的內容會放棄，所以要先 finish。 */
  close(): void {
    this.closed = true;
    this.saver.stop();
    this.hush();
    this.thumbs.dispose();
    this.pool.dispose();
  }

  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => this.listeners.delete(l); };
  snapshot = (): number => this.version;
  /** 專案以外的東西變了（例如字型載好了），請畫面重畫一次。 */
  touch = (): void => this.emit();
  private emit(): void { this.version++; for (const l of this.listeners) l(); }
}

export const EditorContext = createContext<Editor | undefined>(undefined);
/** 編輯器有任何變動就重新渲染；播放位置變動很頻繁，要另外用 useTime。 */
export function useEditor(): Editor {
  const editor = useContext(EditorContext)!;
  useSyncExternalStore(editor.subscribe, editor.snapshot);
  return editor;
}
export function useTime(step = 1): number {
  const { player } = useEditor();
  return useSyncExternalStore((l) => player?.subscribe(l) ?? (() => {}), () => Math.floor((player?.time ?? 0) / step) * step);
}
export function usePlaying(): boolean {
  const { player } = useEditor();
  return useSyncExternalStore((l) => player?.subscribe(l) ?? (() => {}), () => player?.isPlaying ?? false);
}
