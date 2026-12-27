import { readFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeWhole } from './disk.mjs';

const CONFIG = JSON.parse(readFileSync(join(import.meta.dirname, '../src/shared/claude.json'), 'utf8'));

/** 介面只給模型和要校對的內容，其他都由這裡決定，所以介面沒辦法用使用者的金鑰做別的事。 */
export function requestOf({ model, content } = {}, config = CONFIG) {
  const chosen = config.models.find((m) => m.id === model);
  if (!chosen) throw new Error('找不到選擇的 Claude 模型，請在設定換一個');
  if (typeof content !== 'string' || !content || content.length > config.maxContent) throw new Error('要校對的內容太多，或是空的');
  return { model, ...config.request, messages: [{ role: 'user', content }], ...(chosen.plain ? {} : config.fallback) };
}

/** Claude 的金鑰與連線。金鑰用系統的安全儲存加密，只在主程序解開，不會傳回介面。 */
export function createClaude({ path, cipher, connect, log = () => {} }) {
  const asking = new Map();
  const load = async () => {
    const sealed = await readFile(path).catch(() => undefined);
    if (!sealed) return undefined;
    try { return cipher.decryptString(sealed); } catch { throw new Error('金鑰讀不出來，請在設定重新填一次'); }
  };
  const actions = {
    /** 換了電腦或鑰匙圈就解不開，那樣等於沒填，要讓使用者重新填。 */
    'claude:has-key': async () => !!(await load().catch((e) => { log(e.message); })),
    async 'claude:set-key'(key) {
      if (!key) { await rm(path, { force: true }); return; }
      if (!cipher.isEncryptionAvailable()) throw new Error('這台電腦無法安全保存金鑰');
      await writeWhole(path, cipher.encryptString(key), 0o600);
    },
    async 'claude:ask'(id, request) {
      const control = new AbortController();
      const { signal } = control;
      asking.set(id, control);
      const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('已取消')), { once: true }));
      stopped.catch(() => {});
      try {
        const full = requestOf(request);
        const key = await load();
        if (!key) throw new Error('還沒填 Claude 金鑰');
        signal.throwIfAborted();
        return await Promise.race([stopped, connect(key, full, signal)]);
      } catch (e) { throw signal.aborted ? new Error('已取消') : e; } finally { asking.delete(id); }
    },
    'claude:cancel': (id) => asking.get(id)?.abort(),
  };
  return { actions, release: () => { for (const c of asking.values()) c.abort(); } };
}

export async function askClaude(key, request, signal) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // 網址寫死，不跟著環境變數走，金鑰才不會送到別的地方。
  const client = new Anthropic({ apiKey: key, authToken: null, baseURL: 'https://api.anthropic.com', logLevel: 'off' });
  try {
    const { stop_reason, content } = await client.beta.messages.create(request, { signal });
    return { stop_reason, content };
  } catch (e) {
    if (e instanceof Anthropic.APIUserAbortError) throw new Error('已取消');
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
