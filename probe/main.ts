import { fromFile, type ByteSource } from './source';
import { capabilities, exporting, inspect, seeking, throughput } from './tests';

interface Host {
  jobs: { index: number; name: string; size: number; tests: string[] }[];
  read(index: number, start: number, end: number): Promise<Uint8Array>;
  save(name: string, data: ArrayBuffer): Promise<void>;
  done(report: unknown): void;
}
const host = (window as any).probeHost as Host | undefined;
const status = document.querySelector('#status')!;
const log = document.querySelector('#log')!;
const report: Record<string, any> = {};
const show = () => { log.textContent = JSON.stringify(report, (k, v) => (k === 'times' ? undefined : v), 1); };

async function run(src: ByteSource, tests: string[], save?: (b: ArrayBuffer) => Promise<void>) {
  const out: Record<string, unknown> = (report[src.name] = {});
  const all: Record<string, () => Promise<unknown>> = {
    inspect: () => inspect(src),
    play: () => throughput(src),
    play2: () => throughput(src, 2),
    seek: () => seeking(src),
    export: async () => {
      const { result, buffer } = await exporting(src);
      await save?.(buffer);
      return result;
    },
  };
  for (const name of tests) {
    status.textContent = `${src.name}：${name}`;
    try { out[name] = await all[name](); } catch (e) { out[name] = { error: String(e) }; }
    show();
  }
}

document.querySelector('#files')!.addEventListener('change', async (e) => {
  report.device = await capabilities();
  for (const f of (e.target as HTMLInputElement).files ?? [])
    await run(fromFile(f), ['inspect', 'play', 'play2', 'seek', 'export']);
  status.textContent = '完成，請按「複製結果」';
});
document.querySelector('#copy')!.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(log.textContent ?? '');
    status.textContent = '已複製';
  } catch { status.textContent = '無法自動複製，請長按下方文字選取'; }
});

if (host) {
  try {
    report.device = await capabilities();
    for (const job of host.jobs) {
      const src = { name: job.name, size: job.size, read: (s: number, e: number) => host.read(job.index, s, e) };
      await run(src, job.tests, (b) => host.save(job.name, b));
    }
  } catch (e) { report.fatal = String(e); }
  host.done(report);
}
