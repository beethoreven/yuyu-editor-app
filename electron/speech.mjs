import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

/** 語音模型的下載與辨識。聲音只寫到這台電腦的暫存檔，用完就刪。 */
export function createSpeech({ models, temp, binary, report, fetchModel = fetch }) {
  const downloads = new Map();
  const recordings = new Map();
  let running;
  const file = (id) => {
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error('模型名稱不對');
    return join(models, `${id}.bin`);
  };

  return {
    async 'speech:installed'(list) {
      const found = [];
      // 下載到一半就關掉 App 會留下不完整的檔案。
      for (const { id } of list) if (!downloads.has(id)) await rm(`${file(id)}.part`, { force: true });
      for (const { id, bytes } of list) if ((await stat(file(id)).catch(() => undefined))?.size === bytes) found.push(id);
      return found;
    },
    async 'speech:download'({ id, url, bytes, sha256 }) {
      if (new URL(url).origin !== 'https://huggingface.co') throw new Error('不允許的下載位置');
      if (downloads.has(id)) throw new Error('已經在下載了');
      const control = new AbortController();
      downloads.set(id, control);
      const part = `${file(id)}.part`;
      try {
        await mkdir(models, { recursive: true });
        const reply = await fetchModel(url, { signal: control.signal });
        if (!reply.ok) throw new Error(`下載失敗（${reply.status}）`);
        const out = await open(part, 'w');
        const hash = createHash('sha256');
        let [done, shown] = [0, 0];
        try {
          for await (const chunk of reply.body) {
            hash.update(chunk);
            await out.write(chunk);
            done += chunk.length;
            if (done > bytes) break;
            if (Date.now() - shown > 200) { shown = Date.now(); report(`download:${id}`, done / bytes); }
          }
        } finally { await out.close(); }
        if (done !== bytes || hash.digest('hex') !== sha256) throw new Error('下載的檔案不完整，請再試一次');
        await rename(part, file(id));
      } catch (e) {
        await rm(part, { force: true });
        if (control.signal.aborted) throw new Error('已取消');
        throw e instanceof TypeError ? new Error('連不上網路，請檢查網路後再試') : e;
      } finally { downloads.delete(id); }
    },
    'speech:cancel-download': (id) => downloads.get(id)?.abort(),
    'speech:remove': (id) => rm(file(id), { force: true }),

    async 'speech:begin'() {
      await mkdir(temp, { recursive: true });
      const id = randomUUID();
      const path = join(temp, `${id}.pcm`);
      recordings.set(id, { path, handle: await open(path, 'w') });
      return id;
    },
    /** 取出聲音的途中取消時，把暫存檔清掉。 */
    async 'speech:discard'(id) {
      const entry = recordings.get(id);
      recordings.delete(id);
      await entry?.handle.close();
      if (entry) await rm(entry.path, { force: true });
    },
    'speech:append': async (id, data) => { await recordings.get(id).handle.write(data); },
    async 'speech:run'(id, model, prompt) {
      const { path, handle } = recordings.get(id);
      recordings.delete(id);
      await handle.close();
      const program = await binary();
      if (running) { await rm(path, { force: true }); throw new Error('正在辨識另一段聲音'); }
      try {
        // 留兩個核心給介面和系統。
        const threads = String(Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2))));
        return await new Promise((resolve, reject) => {
          const child = spawn(program, [file(model), path, threads, prompt], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
          running = child;
          const out = [];
          child.stdout.on('data', (d) => out.push(d));
          child.stderr.on('data', (d) => { const last = String(d).trim().split('\n').at(-1); if (/^\d+$/.test(last)) report('speech', Number(last) / 100); });
          child.on('error', () => reject(new Error('語音辨識程式無法啟動')));
          child.on('close', (code, signal) => {
            if (signal) reject(new Error('已取消'));
            else if (code) reject(new Error('語音辨識失敗，可以換一個模型再試'));
            else resolve(JSON.parse(Buffer.concat(out).toString('utf8')));
          });
        });
      } finally { running = undefined; await rm(path, { force: true }); }
    },
    'speech:cancel': () => { running?.kill(); },
  };
}

/** Windows 有些電腦的 CPU 沒有 AVX2，執行快的那一版會直接當掉，所以先問過再選。 */
export const pickFaster = (basic, fast) => {
  let answer;
  return () => (answer ??= new Promise((resolve) => {
    execFile(basic, [], { windowsHide: true }, (error) => resolve(error ? basic : fast));
  }));
};

/** Claude 的金鑰與連線。金鑰用系統的安全儲存加密，只在主程序解開，不會傳回介面。 */
export function createClaude({ path, cipher, connect }) {
  const load = async () => {
    const sealed = await readFile(path).catch(() => undefined);
    if (!sealed) return undefined;
    try { return cipher.decryptString(sealed); } catch { throw new Error('金鑰讀不出來，請在設定重新填一次'); }
  };
  return {
    'claude:has-key': async () => !!(await stat(path).catch(() => undefined)),
    async 'claude:set-key'(key) {
      if (!key) { await rm(path, { force: true }); return; }
      if (!cipher.isEncryptionAvailable()) throw new Error('這台電腦無法安全保存金鑰');
      const out = await open(path, 'w', 0o600);
      try { await out.write(cipher.encryptString(key)); } finally { await out.close(); }
    },
    async 'claude:ask'(request) {
      const key = await load();
      if (!key) throw new Error('還沒填 Claude 金鑰');
      return connect(key, request);
    },
  };
}

export async function askClaude(key, request) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: key, authToken: null });
  try {
    const { stop_reason, content } = await client.beta.messages.create(request);
    return { stop_reason, content };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude 金鑰不正確，請在設定重新填一次');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('這把金鑰沒有使用這個模型的權限');
    if (e instanceof Anthropic.NotFoundError) throw new Error('找不到選擇的 Claude 模型，請在設定換一個');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude 目前太忙或已達用量上限，請稍後再試');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('連不上 Claude，請檢查網路');
    if (e instanceof Anthropic.APIError && /credit balance/i.test(e.message)) throw new Error('Claude 帳戶的額度不足');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude 沒有回應（${e.status ?? '未知'}）`);
    throw e;
  }
}
