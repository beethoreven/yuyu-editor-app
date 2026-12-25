import { type CaptionItem, type Clip, type Media, type Project, SECOND, newClip, newProject } from '../src/core/model';

export const media = (id: string, seconds: number): Media => ({
  id, kind: 'video', name: `${id}.mp4`, location: `/v/${id}.mp4`, size: 1, duration: seconds * SECOND, width: 1920, height: 1080, hasAudio: true,
});
/** 每個片段的 id 和素材同名，方便比對。 */
export function project(...lengths: [string, number][]): Project {
  const p = newProject('測試');
  for (const [id, seconds] of lengths) {
    p.media[id] = media(id, seconds);
    p.clips.push({ ...newClip(p.media[id]), id } as Clip);
  }
  return p;
}
export const caption = (id: string, start: number, end: number): CaptionItem =>
  ({ id, type: 'caption', start: start * SECOND, duration: (end - start) * SECOND, text: id });
export const spans = (p: Project) => p.items.map((i) => [i.id, i.start / SECOND, (i.start + i.duration) / SECOND]);
