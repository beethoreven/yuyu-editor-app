import type { Animatable, Keyframe, Micros, Transform } from './model';

const KEYS: Animatable[] = ['x', 'y', 'scale', 'rotation', 'opacity'];
const ease = (t: number) => t * t * (3 - 2 * t);

export function transformAt(base: Transform, keyframes: Keyframe[], time: Micros): Transform {
  if (!keyframes.length) return base;
  const out = { ...base };
  for (const key of KEYS) {
    const frames = keyframes.filter((k) => k.values[key] !== undefined);
    if (!frames.length) continue;
    const after = frames.findIndex((k) => k.time > time);
    if (after === 0) out[key] = frames[0].values[key]!;
    else if (after < 0) out[key] = frames.at(-1)!.values[key]!;
    else {
      const a = frames[after - 1];
      const b = frames[after];
      const t = ease((time - a.time) / (b.time - a.time));
      out[key] = a.values[key]! + (b.values[key]! - a.values[key]!) * t;
    }
  }
  return out;
}

export function setKeyframe(keyframes: Keyframe[], time: Micros, values: Keyframe['values']): Keyframe[] {
  const same = keyframes.find((k) => k.time === time);
  const rest = keyframes.filter((k) => k.time !== time);
  return [...rest, { time, values: { ...same?.values, ...values } }].sort((a, b) => a.time - b.time);
}
