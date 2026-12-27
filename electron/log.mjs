import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

/** 一筆最長這麼多字，出錯的堆疊看得到開頭就夠了。 */
const LONGEST = 1000;
const literal = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
/** 家目錄在錯誤訊息裡可能的寫法：原樣、斜線反過來的、反斜線重複的、寫成網址的。 */
const homeOf = (home) => {
  const slashed = home.replaceAll('\\', '/');
  const forms = [home, slashed, home.replaceAll('\\', '\\\\'), encodeURI(slashed)].filter((f) => f.length > 1);
  return forms.length ? new RegExp(`(?:${[...new Set(forms)].map(literal).join('|')})(?![\\w-])`, 'gi') : /(?!)/g;
};
/**
 * 使用者可能把記錄檔傳給別人：金鑰（不會出現在錯誤訊息裡，萬一有也不能寫下來）和帶有帳號名稱的家目錄都換掉。
 * 換行合成一行，錯誤訊息才不能假裝成另一筆。要先換掉再截短，不然切到一半的就認不出來。
 */
const cleaner = (home) => (text) => String(text).replace(/sk-[\w-]{8,}/g, '（金鑰）').replace(home, '~').replace(/[\r\n\u2028\u2029]\s*/g, ' ｜ ').slice(0, LONGEST);

/** 出錯的原因寫在一個檔案裡，方便之後查。寫滿了換一份，最多留兩份。寫不進去就算了，不能影響 App。 */
export function createLog({ path, limit = 512 << 10, home = homedir() }) {
  const clean = cleaner(homeOf(home));
  let last = Promise.resolve();
  const write = async (line) => {
    await mkdir(dirname(path), { recursive: true });
    const { size } = await stat(path).catch(() => ({ size: 0 }));
    if (size + Buffer.byteLength(line) > limit) await rename(path, `${path}.old`).catch(() => {});
    await appendFile(path, line);
  };
  const log = (text) => {
    const line = `${new Date().toLocaleString('sv-SE')} ${clean(text)}\n`;
    last = last.then(() => write(line)).catch(() => {});
    return last;
  };
  return { log, path };
}
