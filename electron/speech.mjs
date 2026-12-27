import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { explain } from './disk.mjs';

/** 模型的網址、大小和檢查碼。介面只給 id，不能指定要下載或執行什麼。 */
const MODELS = JSON.parse(readFileSync(join(import.meta.dirname, '../src/shared/models.json'), 'utf8'));
const cancelled = () => new Error('已取消');

/** 語音模型的下載與辨識。聲音只寫到這台電腦的暫存檔，用完就刪。 */
export function createSpeech({ models, temp, binary, report, log = () => {}, fetchModel = fetch, list = MODELS }) {
  /** 正在下載的模型：進度、怎麼取消、什麼時候結束。 */
  const downloads = new Map();
  /** 從開始收聲音到辨識結束的每一次聽寫。 */
  const recordings = new Map();
  /** 這次啟動後核對過內容的模型。 */
  const verified = new Set();
  let current;
  const known = (id) => { const m = list.find((x) => x.id === id); if (!m) throw new Error('沒有這個模型'); return m; };
  const file = (id) => join(models, `${known(id).id}.bin`);

  const fetchInto = async ({ id, url, bytes, sha256 }, signal, onProgress) => {
    const part = `${file(id)}.part`;
    try {
      await mkdir(models, { recursive: true });
      const reply = await fetchModel(url, { signal });
      if (!reply.ok) throw new Error(`下載失敗（${reply.status}）`);
      const out = await open(part, 'w');
      const hash = createHash('sha256');
      let [done, shown] = [0, 0];
      try {
        for await (const chunk of reply.body) {
          signal.throwIfAborted();
          hash.update(chunk);
          await out.write(chunk);
          done += chunk.length;
          if (done > bytes) break;
          if (Date.now() - shown > 200) { shown = Date.now(); onProgress(done / bytes); }
        }
      } finally { await out.close(); }
      if (done < bytes) throw new Error('下載的檔案不完整，請再試一次');
      // 整個下載完了內容卻不同，是來源換了檔案，再試幾次都一樣。
      if (done > bytes || hash.digest('hex') !== sha256) throw new Error('下載的模型和這一版 App 需要的不同，請更新 App');
      signal.throwIfAborted();
      await rename(part, file(id));
      verified.add(id);
    } catch (e) {
      await rm(part, { force: true }).catch((x) => log(`清不掉沒下載完的模型：${explain(x)}`));
      if (signal.aborted) throw cancelled();
      throw e instanceof TypeError ? new Error('連不上網路，請檢查網路後再試') : e;
    }
  };
  /** 模型是交給沙箱外的程式讀的，每次啟動後第一次用之前先核對內容，確定沒有被換掉或壞掉。 */
  const verify = async ({ id, sha256 }, signal) => {
    if (verified.has(id)) return;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file(id), { highWaterMark: 4 << 20, signal })) hash.update(chunk);
    if (hash.digest('hex') !== sha256) { await rm(file(id), { force: true }); throw new Error('語音模型的檔案壞掉了，已經移除，請重新下載'); }
    verified.add(id);
  };
  const listen = (program, args, signal) => new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, { once: true });
    const out = [];
    let [line, reason] = ['', ''];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.setEncoding('utf8').on('data', (d) => {
      const lines = (line + d).split('\n');
      line = lines.pop();
      for (const l of lines.map((x) => x.trim())) if (/^\d+$/.test(l)) report('speech', Number(l) / 100); else if (l.startsWith('error ')) reason = l;
    });
    child.on('error', (e) => { log(`語音辨識程式無法啟動：${explain(e)}`); reject(new Error('語音辨識程式無法啟動')); });
    child.on('close', (code, killed) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) { reject(cancelled()); return; }
      const failed = () => reject(new Error('語音辨識失敗，可以換一個模型再試'));
      if (code || killed) { log(`語音辨識程式沒有正常結束：${killed ?? code} ${reason || line.trim().slice(0, 200)}`); failed(); return; }
      try { resolve(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch { log('語音辨識程式的結果讀不出來'); failed(); }
    });
  });
  const discard = async (id) => {
    const entry = recordings.get(id);
    recordings.delete(id);
    await entry?.handle.close().catch(() => {});
    if (entry) await rm(entry.path, { force: true });
  };

  const actions = {
    async 'speech:installed'() {
      const found = [];
      for (const { id, bytes } of list) {
        // 下載到一半就關掉 App 會留下不完整的檔案。刪不掉也不影響查詢。
        if (!downloads.has(id)) await rm(`${file(id)}.part`, { force: true }).catch((e) => log(`清不掉沒下載完的模型：${explain(e)}`));
        if ((await stat(file(id)).catch(() => undefined))?.size === bytes) found.push(id);
      }
      return found;
    },
    'speech:downloading': () => Object.fromEntries([...downloads].map(([id, d]) => [id, d.ratio])),
    /** 已經在下載的話，接著等同一次的結果。 */
    async 'speech:download'(id) {
      const model = known(id);
      const going = downloads.get(id);
      if (going && !going.control.signal.aborted) return going.done;
      // 剛取消的那次還在收尾，兩次會寫進同一個檔案。
      await going?.done.catch(() => {});
      if (downloads.has(id)) return downloads.get(id).done;
      const control = new AbortController();
      const entry = { control, ratio: 0 };
      downloads.set(id, entry);
      entry.done = fetchInto(model, control.signal, (r) => { entry.ratio = r; report(`download:${id}`, r); }).finally(() => downloads.delete(id));
      return entry.done;
    },
    'speech:cancel-download': (id) => downloads.get(id)?.control.abort(),
    'speech:remove': (id) => { verified.delete(id); return rm(file(id), { force: true }); },

    async 'speech:begin'() {
      await mkdir(temp, { recursive: true });
      const id = randomUUID();
      const path = join(temp, `${id}.pcm`);
      recordings.set(id, { path, handle: await open(path, 'w'), control: new AbortController(), running: false });
      return id;
    },
    async 'speech:append'(id, data) {
      const entry = recordings.get(id);
      if (!entry) throw cancelled();
      await entry.handle.write(data);
    },
    async 'speech:run'(id, modelId) {
      const entry = recordings.get(id);
      if (!entry) throw cancelled();
      const before = current;
      if (before && !before.control.signal.aborted) { await discard(id); throw new Error('正在辨識另一段聲音'); }
      const { path, handle, control: { signal } } = entry;
      entry.running = true;
      current = entry;
      const ended = Promise.withResolvers();
      entry.ended = ended.promise;
      try {
        await handle.close();
        const model = known(modelId);
        // 剛取消的那次還沒完全結束。
        await before?.ended;
        signal.throwIfAborted();
        await verify(model, signal);
        const program = await binary();
        signal.throwIfAborted();
        // 留一半的核心給介面和系統。
        const threads = String(Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2))));
        return await listen(program, [file(model.id), path, threads, model.prompt], signal);
      } catch (e) { throw signal.aborted ? cancelled() : e; } finally {
        recordings.delete(id);
        if (current === entry) current = undefined;
        ended.resolve();
        await rm(path, { force: true }).catch((e) => log(`清不掉聲音暫存檔：${explain(e)}`));
      }
    },
    /** 不管在收聲音、核對模型還是辨識，都停得下來。 */
    async 'speech:cancel'(id) {
      const entry = recordings.get(id);
      if (!entry) return;
      entry.control.abort();
      if (!entry.running) await discard(id);
    },
  };
  return {
    actions,
    busy: () => (downloads.size ? '語音模型還在下載' : current ? '字幕還在聽寫' : undefined),
    /** 頁面不見了，聽寫的結果沒有人收。下載不受影響，頁面回來之後接得上。 */
    async release() { await Promise.allSettled([...recordings.keys()].map((id) => actions['speech:cancel'](id))); },
  };
}

/** Windows 有些電腦的 CPU 沒有 AVX2，執行快的那一版會直接當掉，所以先問過再選。 */
export const pickFaster = (basic, fast) => {
  let answer;
  return () => (answer ??= new Promise((resolve) => {
    execFile(basic, [], { windowsHide: true }, (error) => resolve(error ? basic : fast));
  }));
};
