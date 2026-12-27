import { useSyncExternalStore } from 'react';

/** 一個會變的值，只通知有在看它的元件。進度、訊息這類常變的東西用它，不要驚動整個畫面。 */
export class Signal<T> {
  private listeners = new Set<() => void>();
  constructor(private current: T) {}
  get value(): T { return this.current; }
  set(next: T): void { if (Object.is(next, this.current)) return; this.current = next; for (const l of this.listeners) l(); }
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => this.listeners.delete(l); };
  read = (): T => this.current;
}
export const useSignal = <T>(s: Signal<T>): T => useSyncExternalStore(s.subscribe, s.read);
