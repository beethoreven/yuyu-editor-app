import { setTimeout as wait } from 'node:timers/promises';

/** 從終端機打開 App 時會帶進來、會改變連線的環境變數：金鑰送到哪裡，和要不要檢查對方的憑證。Windows 不分大小寫。 */
export const unsafeVariables = (names) => names.filter((n) => /^(ANTHROPIC_.*|NODE_TLS_REJECT_UNAUTHORIZED)$/i.test(n));
/** 有沒有要求從外面操作頁面。這兩個參數由 Chromium 自己處理，不受打包時關掉的那些開關管。 */
export const wantsDebugging = (hasSwitch) => ['remote-debugging-port', 'remote-debugging-pipe'].some(hasSwitch);
/** 視訊通話的連線不受內容安全政策管，也不經過 webRequest。固定走一個不存在的代理，剩下的路也連不出去，連本機都不行。 */
export const NOWHERE = { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' };

/** 頁面只能讀自己和記憶體裡的東西。主程序送出的請求沒有 webContentsId，頁面檔案是由它用 file: 讀出來的。 */
export const staysLocal = ({ url, webContentsId }) => /^(app|blob|data|devtools):/.test(url) || (webContentsId === undefined && url.startsWith('file:'));

/** 只開放麥克風：要明確只有聲音才給，其他權限一律不給。types 是這次要用的種類。 */
export const onlySound = (permission, types) => permission === 'media' && types.length > 0 && types.every((t) => t === 'audio');

/** 開和關成對呼叫；電腦不要睡著、螢幕不要關各自計數。 */
export function createPower(blocker) {
  const counter = (type) => {
    let [holds, id] = [0, undefined];
    const set = (next) => {
      holds = Math.max(0, next);
      if (holds && id === undefined) id = blocker.start(type);
      if (!holds && id !== undefined) { blocker.stop(id); id = undefined; }
    };
    return { change: (on) => set(holds + (on ? 1 : -1)), reset: () => set(0) };
  };
  const [awake, lit] = [counter('prevent-app-suspension'), counter('prevent-display-sleep')];
  return { hold: (on, screen) => (screen ? lit : awake).change(on), reset: () => { awake.reset(); lit.reset(); } };
}

const DETAILS = { 影片還在輸出: '離開後這次輸出會取消。', 正在錄旁白: '錄到這裡的會先存好。' };
/**
 * 關視窗前的問答，回傳能不能關。先看有沒有正在做的事，確定要離開才停下來並存完最後的改動。
 * run 在頁面裡執行一段程式；gone 回傳一個在頁面當掉時完成的 Promise，這時沒有東西可以等。
 * ask 回傳使用者有沒有選後面那個按鈕。
 */
export function createLeaving({ run, gone, ask, busy, patience = 5000 }) {
  const GONE = {};
  const LATE = {};
  return async () => {
    const lost = gone().then(() => GONE);
    // 頁面忙到沒辦法回答時，用主程序自己知道的。
    const doing = await Promise.race([run('window.yuyuEditorUnfinished?.()').catch(() => undefined), lost, wait(patience, undefined)]);
    if (doing === GONE) return true;
    const what = doing || busy();
    if (what && !(await ask(`${what}，確定要離開嗎？`, DETAILS[what] ?? '離開後會停下來，還沒做完的部分要重新做。', ['先不要', '離開']))) return false;
    const saving = Promise.race([run('window.yuyuEditorFinish?.() ?? true').catch(() => false), lost]);
    for (;;) {
      const saved = await Promise.race([saving, wait(patience, LATE)]);
      if (saved === LATE) {
        if (await ask('最後的改動還沒存完，要繼續等，還是直接離開？', '專案所在的磁碟可能很慢。直接離開的話，最後的改動可能會不見。', ['繼續等', '直接離開'])) return true;
        continue;
      }
      return saved !== false || ask('最後的改動沒有存成功，確定要離開嗎？', '可能是磁碟空間不夠，或專案所在的磁碟拔掉了。', ['先不要', '離開']);
    }
  };
}
