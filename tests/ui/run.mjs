// 用法：electron tests/ui/run.mjs <輸出資料夾> <示範素材資料夾> <desktop|phone> [basic|speech|vision|extras|long|gestures|layers|sound]
// 比較慢的電腦可以設環境變數 SLOW，等待時間會乘上這個倍數。
// speech 需要環境變數 MODELS 指向放語音模型的資料夾。
// 在真正的 App 裡用滑鼠和鍵盤操作，檢查結果並截圖。
import { app } from 'electron';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

process.env.YUYU_EDITOR_TEST = '1';
const [out, media, mode, part = 'basic'] = process.argv.slice(2);
const slow = Number(process.env.SLOW ?? 1);
const phone = mode === 'phone';
app.setPath('userData', join(out, 'profile'));
const limit = setTimeout(() => { console.error('逾時'); app.exit(2); }, 100_000 * slow);
const { start } = await import('../../electron/main.mjs');

let picks = [];
let mediaAt = media;
let asking;
const dialogs = {
  showOpenDialog: async (options) => { asking = options; return { canceled: false, filePaths: picks.map((n) => join(mediaAt, n)) }; },
  showMessageBox: async () => ({ response: 1 }),
  showSaveDialog: async ({ defaultPath }) => ({ canceled: false, filePath: defaultPath }),
};
const results = [];
let win;
const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(code, what, ms = 8000) {
  const end = Date.now() + ms * slow;
  while (Date.now() < end) { const v = await js(`const v = ${code}; return v instanceof Node ? true : v`); if (v) return v; await sleep(60); }
  throw new Error(`等不到：${what}`);
}
const place = (finder) => until(`(() => { const el = ${finder}; if (!el) return; el.scrollIntoView({ block: 'nearest', inline: 'center' }); const r = el.getBoundingClientRect(); return r.width && !el.disabled && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, finder);
const byName = (name) => `[...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.innerText).trim() === ${JSON.stringify(name)} && b.getClientRects().length).at(-1)`;
const mouse = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
async function clickAt(x, y) { mouse('mouseMove', x, y); mouse('mouseDown', x, y); await sleep(20); mouse('mouseUp', x, y); await sleep(120); }
const click = async (finder) => { const p = await place(finder); await clickAt(p.x, p.y); };
const press = (name) => click(byName(name));
async function drag(from, dx, dy = 0) {
  mouse('mouseMove', from.x, from.y); mouse('mouseDown', from.x, from.y);
  for (let i = 1; i <= 10; i++) { mouse('mouseMove', from.x + (dx * i) / 10, from.y + (dy * i) / 10, { modifiers: ['leftButtonDown'] }); await sleep(16); }
  mouse('mouseUp', from.x + dx, from.y + dy); await sleep(150);
}
const key = async (keyCode, modifiers = []) => { for (const type of ['keyDown', 'char', 'keyUp']) if (type !== 'char' || !modifiers.length) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(120); };
const unnamed = new Set();
/** 滑鼠停在按鈕上，回傳跳出來的說明；沒有就是空字串。 */
const hover = async (finder) => {
  mouse('mouseMove', 1, 1); await sleep(80);
  const p = await js(`const r = (${finder}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }`);
  mouse('mouseMove', p.x, p.y); await sleep(600);
  return js('const t = document.querySelector(".tip:popover-open"); if (!t) return ""; const r = t.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight ? t.innerText : "超出畫面"');
};
const shot = async (name) => { await sleep(450);
  for (const b of await js('return [...document.querySelectorAll("button")].filter((b) => !b.textContent.trim() && !b.dataset.tip && !b.getAttribute("aria-label")).map((b) => b.outerHTML.slice(0, 120))')) unnamed.add(b);
  await writeFile(join(out, `${mode}_${name}.png`), (await win.webContents.capturePage()).toPNG()); };
const root = join(out, 'projects');
const saved = async () => { await js('await window.yuyuEditorFlush()'); const [id] = await readdir(root); return JSON.parse(await readFile(join(root, id, 'project.json'), 'utf8')); };
const check = (name, ok, detail = '') => { results.push(`${ok ? 'OK ' : 'NG '}${name}${ok ? '' : `　${JSON.stringify(detail)}`}`); };
const tool = async (name) => { if (phone && await js(`return !(${byName(name)})`)) await press('更多'); await press(name); };
const closePanel = async () => { if (await js(`return !!(${byName('完成')})`)) await press('完成'); };
const seek = async (seconds) => {
  await js(`document.querySelector('.scroll').scrollLeft = ${seconds * 60}`);
  const shown = `(() => { const all = document.querySelector('.time b').innerText.split(':').map(Number).reduce((a, b) => a * 60 + b, 0); return Math.abs(all - ${seconds}) < 0.15; })()`;
  await until(shown, `跳到 ${seconds} 秒`);
  await sleep(150);
};

/** 從檔案總管把檔案拖到編輯畫面。 */
const drop = async (...names) => {
  const data = { items: [], files: names.map((n) => join(media, n)), dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'dragOver', 'dragOver', 'drop']) { await win.webContents.debugger.sendCommand('Input.dispatchDragEvent', { type, x: 200, y: 300, data }); await sleep(60); }
};
const asked = [];
/** 假的 Claude：對有「海鷗」的句子給兩個改法，另外對第一句給一個，用來確認流程，不會連到外面。 */
const connect = async (key, request) => {
  asked.push({ key, request });
  const { 要校對的字幕: lines } = JSON.parse(request.messages[0].content);
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ findings: lines.filter((l) => l.id === 0 || l.text.includes('海鷗')).map((l) => (l.text.includes('海鷗') ? { id: l.id, options: [l.text.replace('海鷗', '大海鷗'), l.text.replace('海鷗', '小海鷗')], reason: '測試用的理由' } : { id: l.id, options: [`${l.text}！`], reason: '語氣' })) }) }] };
};
const cipher = { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(Buffer.from(t).toString('base64')), decryptString: (b) => Buffer.from(b.toString(), 'base64').toString() };
const fetchModel = async (url) => ({ ok: true, body: createReadStream(join(process.env.MODELS, url.split('/').at(-1))) });
const deselect = () => js('document.querySelector(".content").dispatchEvent(new MouseEvent("click", { bubbles: true }))');
const option = (label, name) => click(`[...document.querySelectorAll('[aria-label="${label}"] button')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(name)}))`);
const jobDone = async (what, ms = 45000) => { await sleep(300); await until('!document.querySelector(".job")', what, ms); await sleep(300); };
const message = () => js('return document.querySelector(".toast")?.innerText ?? ""');
async function open(...files) {
  picks = files;
  await press('新影片');
  await click('document.querySelector(".start")');
  await until(`document.querySelectorAll(".clip").length === ${files.length}`, '匯入');
  await sleep(500);
}

async function speech() {
  await press('設定');
  await press('下載Whisper 小');
  await until(`${byName('刪除Whisper 小')}`, '模型下載完成', 20000);
  check('模型下載並驗證雜湊', true);
  const stored2 = () => readdir(join(out, 'profile', 'models'));
  await press('下載Whisper 最小');
  await until(`${byName('刪除Whisper 最小')}`, '第二個模型下載完成', 20000);
  await press('刪除Whisper 最小');
  check('刪除前會先問，還沒刪', (await stored2()).length === 2, await stored2());
  await shot('19_刪除模型');
  await writeFile(join(out, 'profile', 'models', 'base.bin.part'), 'x');
  await press('確定刪除Whisper 最小');
  await until(`${byName('下載Whisper 最小')}`, '刪除完成');
  check('模型檔案真的刪掉，下載到一半的殘檔也清掉', (await stored2()).join() === 'small.bin', await stored2());
  await click('[...document.querySelectorAll(".model-pick")].find((b) => b.innerText.includes("Whisper 小"))');
  await shot('20_設定');
  await press('授權資訊');
  check('授權資訊列出套件與素材', await js('return document.querySelectorAll(".credits details").length') >= 12, await js('return document.querySelectorAll(".credits details").length'));
  await press('返回');
  await press('完成');

  await open('說話.mp4');
  check('加入影片後直接看得到「字幕」', await js(`return !!(${byName('字幕')})`));
  await click('document.querySelector(".clip")');
  await tool('字幕');
  check('選取片段時也找得到「字幕」', await js(`return !!(${byName('自動產生')})`));
  await closePanel();
  await deselect();
  await press('字幕');
  await press('自動產生');
  await until(`${byName('開始')}`, '可以開始');
  await shot('21_自動字幕');
  await press('開始');
  await until('document.querySelectorAll(".caption-list li").length > 0', '辨識完成', 60000);
  const lines = (await saved()).items.filter((i) => i.type === 'caption').sort((a, b) => a.start - b.start);
  const all = lines.map((l) => l.text).join('');
  check('辨識出國語內容', all.includes('海邊') && all.includes('捷運') && lines.length >= 5, lines.map((l) => l.text));
  check('每句長度適中、時間不重疊', lines.every((l) => [...l.text].length <= 18) && lines.slice(1).every((l, i) => l.start >= lines[i].start + lines[i].duration), lines.map((l) => [l.start, l.duration]));
  check('聽寫不會自己送去校對', asked.length === 0);
  const step = (name) => `[...document.querySelectorAll('.steps button')].find((b) => b.innerText.includes('${name}'))`;
  check('沒有金鑰時校對鎖住，直接到編修', await js(`const b = ${step('AI 校對')}; const r = b.getBoundingClientRect(); return b.ariaDisabled === 'true' && document.elementFromPoint(r.x + 30, r.y + 20)?.closest('button') === b && ${step('編修')}.classList.contains('on')`));
  await click(step('AI 校對'));
  check('點鎖住的校對只會說明，不會進去', (await message()).includes('金鑰') && await js(`return ${step('編修')}.classList.contains('on')`));
  await shot('22_校對鎖住');
  await press('填金鑰');
  await click('document.querySelector(".key-form input")');
  await win.webContents.insertText('test-key-123');
  await press('儲存');
  await until('document.body.innerText.includes("金鑰已經存好")', '金鑰存好');
  const stored = await readFile(join(out, 'profile', 'claude.key'), 'utf8');
  // Windows 沒有這種權限，檔案放在使用者自己的資料夾裡。
  check('金鑰不是明文存放，檔案只有自己能讀', !stored.includes('test-key') && (process.platform === 'win32' || ((await stat(join(out, 'profile', 'claude.key'))).mode & 0o77) === 0));
  await press('完成');
  await until(`${step('AI 校對')}.ariaDisabled === 'false'`, '填好金鑰就解鎖');
  await click(step('AI 校對'));
  await press('跳過，直接編修');
  check('校對可以跳過', await js(`return ${step('編修')}.classList.contains('on')`) && asked.length === 0);
  await click(step('AI 校對'));
  await click('document.querySelector(".panel input.field")');
  await js('document.activeElement.select()');
  await win.webContents.insertText('小魚，七星潭');
  await sleep(200);
  await shot('22_AI校對');
  await press('開始校對');
  await until('document.querySelectorAll(".advice-list li").length === 2', '列出兩句建議');
  const captionsOf = async () => (await saved()).items.filter((i) => i.type === 'caption').sort((a, b) => a.start - b.start);
  let now = await captionsOf();
  check('只列建議，還沒改字幕，時間不變', now.every((c, i) => c.text === lines[i].text && c.start === lines[i].start && c.duration === lines[i].duration) && now.filter((c) => c.advice).length === 2);
  check('送出常用詞和金鑰，沒有檔名或聲音', asked[0].key === 'test-key-123' && asked[0].request.messages[0].content.includes('小魚') && !/說話\.mp4|audio|pcm/.test(JSON.stringify(asked[0].request)));
  await click('[...document.querySelectorAll(".advice-option")].find((b) => b.innerText.includes("小海鷗"))');
  await shot('23_校對建議');
  await press('套用選的 1 句');
  await sleep(300);
  now = await captionsOf();
  check('只改選的那句，其他保留原句', now.filter((c, i) => c.text !== lines[i].text).length === 1 && now.some((c) => c.text.includes('小海鷗') && c.original) && now[0].declined?.length === 1 && !now.some((c) => c.advice), now);
  await shot('24_字幕結果');
  await click(step('AI 校對'));
  await press('開始校對');
  await until('document.querySelectorAll(".advice-list li").length === 1', '第二次校對');
  check('沒採用過的建議不再提', !(await js('return document.querySelector(".advice-list").innerText')).includes('語氣'));
  await press('全部採用');
  await closePanel();
  await press('字幕');
  check('關掉再回來，選的還在', await js('return !!document.querySelector(".advice-option.on")'));
  await press('全部不選');
  await press('都保留原句');
  await sleep(200);
  await click('[...document.querySelectorAll(".caption-list li")].find((l) => l.querySelector("textarea").value.includes("小海鷗")).querySelector("textarea")');
  await sleep(300);
  await click('document.querySelector(\'.caption-tools [aria-label^="還原成"]\')');
  await sleep(200);
  check('可以還原單句', !(await captionsOf()).some((i) => i.text.includes('小海鷗')));
  await closePanel();
  await deselect();
  await tool('剪掉安靜');
  await until('document.querySelectorAll(".ranges li").length > 0', '找到安靜段落', 15000);
  await sleep(300);
  await shot('25_剪掉安靜');
  const before = await saved();
  await click('document.querySelector(".dialog .button.primary")');
  await sleep(400);
  const after = await saved();
  const total = (p) => p.clips.reduce((n, c) => n + (c.out - c.in) / c.speed, 0) / 1e6;
  check('剪掉安靜段落，字幕一句都沒少', total(after) < total(before) - 0.8 && after.items.filter((i) => i.type === 'caption').length === before.items.filter((i) => i.type === 'caption').length, [total(before), total(after)]);
}

async function vision() {
  await open('人.mp4');
  await click('document.querySelector(".clip")');
  await tool('去背');
  await press('開始去背');
  await seek(2);
  await key('s');
  await jobDone('去背');
  check('處理中切開片段，兩段都有去背', (await saved()).clips.length === 2 && (await saved()).clips.every((c) => c.cutout), (await saved()).clips.map((c) => !!c.cutout));
  while ((await saved()).clips.length > 1) { await click('document.querySelectorAll(".clip")[1]'); await key('Backspace'); }
  await press('復原');
  await click('document.querySelector(".clip")');
  await tool('去背');
  await until('document.querySelector(\'[aria-label="去背效果"]\')', '去背選項');
  await option('去背效果', '換成顏色');
  await seek(2);
  check('去背結果存進專案', (await saved()).clips.some((c) => c.cutout?.mode === 'color') && (await readdir(join(root, (await readdir(root))[0]))).some((f) => f.startsWith('去背-')));
  await shot('30_去背');
  await press('取消去背');
  await closePanel();
  await tool('美顏');
  await press('開始');
  await jobDone('找臉');
  await option('美顏分類', '五官');
  check('美顏套用自然預設', (await saved()).clips[0].beauty?.smooth === 0.45, (await saved()).clips[0].beauty);
  await shot('31_美顏');
  await closePanel();
  await deselect();
  await seek(0.2);
  await press('文字');
  await until('document.activeElement.matches("textarea")', '文字輸入框');
  await closePanel();
  const box = await place('document.querySelector(".box")');
  const screen = await js('const r = document.querySelector(".screen").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }');
  await drag(box, screen.x + screen.w * 0.3 - box.x, screen.y + screen.h * 0.4 - box.y);
  await tool('跟著目標');
  await jobDone('追蹤');
  const keys = (await saved()).items[0].keyframes;
  check('文字跟著目標移動', keys.length >= 2 && keys.at(-1).values.x - keys[0].values.x > 0.15, keys);
  await deselect();
  await tool('比例');
  await click('[...document.querySelectorAll(".ratios button")].find((b) => b.innerText.trim() === "9:16")');
  await closePanel();
  await click('document.querySelector(".clip")');
  await tool('跟著人');
  await jobDone('跟著人');
  const clip = (await saved()).clips[0];
  check('換直式後畫面跟著人', clip.transform.scale > 2 && clip.keyframes.length >= 3, [clip.transform, clip.keyframes.length]);
  await seek(3);
  await shot('32_跟著人');
}

/** 很長的影片：匯入、跳轉、播放都要順，記憶體不能跟著檔案變大。 */
async function long() {
  const memory = () => app.getAppMetrics().reduce((n, m) => n + m.memory.workingSetSize, 0) / 1024;
  let start = Date.now();
  await open('長片.mp4');
  check('匯入在 5 秒內', Date.now() - start < 5000, Date.now() - start);
  const times = [];
  for (const t of [3600, 60, 2400, 4300]) { start = Date.now(); await seek(t); times.push(Date.now() - start); }
  check('跳轉到任何地方都在 1.5 秒內', Math.max(...times) < 1500, times);
  await press('播放');
  await sleep(3000);
  const at = await js('return document.querySelector(".time b").innerText');
  await press('暫停');
  check('從 71:40 播放 3 秒', at.startsWith('1:11:4'), at);
  await click('document.querySelector(".clip")');
  await tool('分割');
  check('分割', (await saved()).clips.length === 2);
  await key('=', []);
  const used = Math.round(memory());
  check('記憶體在 1.6 GB 以內', used < 1600, used);
  console.log(`跳轉 ${times.join('、')} 毫秒，記憶體 ${used} MB`);
}

/** 用真的觸控事件操作。hold 是按住多久才開始移動。 */
async function touchDrag(from, dx, hold = 0) {
  const send = (type, x) => win.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(x), y: Math.round(from.y) }] });
  await send('touchStart', from.x);
  await sleep(hold);
  for (let i = 1; i <= 12; i++) { await send('touchMove', from.x + (dx * i) / 12); await sleep(20); }
  await send('touchEnd');
  await sleep(300);
}
const starts = async (type) => (await saved()).items.filter((i) => i.type === type).sort((a, b) => a.start - b.start).map((i) => Number((i.start / 1e6).toFixed(2)));

async function gestures() {
  await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true });
  await open('海邊.mp4', '公園.mp4', '傍晚.mp4');
  await deselect();
  await press('字幕');
  picks = ['字幕.srt'];
  await press('匯入 SRT');
  await until('document.querySelectorAll(".caption-list li").length === 3', '字幕');
  await closePanel();
  await drop('字幕.srt');
  await press('換掉「字幕」');
  await sleep(300);
  check('把字幕檔拖進來會先問，換掉後可以復原', (await message()).includes('換成新的 3 句') && (await message()).includes('復原') && (await starts('caption')).length === 3, await message());
  await closePanel();
  await drop('輕快的歌.m4a');
  await until('document.querySelector(".lane.sound .item[data-id]")', '拖進聲音');
  await sleep(500);
  check('拖一次聲音只會加一條', (await starts('music')).length === 1, await starts('music'));
  await press('復原');
  await deselect();
  const before = await starts('caption');

  // 拖過頭再拖回來。
  await seek(7);
  await click('document.querySelector(".clip")');
  const grip = await place('document.querySelector(".clip.on .grip.right")');
  mouse('mouseMove', grip.x - 9, grip.y); mouse('mouseDown', grip.x - 9, grip.y);
  for (const dx of [-60, -150, -240, -300, -240, -100, -30, 0]) { mouse('mouseMove', grip.x - 9 + dx, grip.y, { modifiers: ['leftButtonDown'] }); await sleep(40); }
  mouse('mouseUp', grip.x - 9, grip.y); await sleep(200);
  const back = await saved();
  check('把手拖過頭再拖回來，字幕都還在', back.items.length === 3 && Math.abs(back.clips[0].out - 9e6) < 2e5 && JSON.stringify(await starts('caption')) === JSON.stringify(before), [back.items.length, back.clips[0].out]);

  // 按下後很快移開、在外面放開，之後滑鼠只是經過，不能被當成拖曳。
  await deselect();
  await seek(3);
  const spot = await js('const r = document.querySelector(".clip").getBoundingClientRect(); return { x: innerWidth / 2 - 40, y: r.y + 30 }');
  const sorter = () => js('return !!document.querySelector(".sorter")');
  mouse('mouseMove', spot.x, spot.y); mouse('mouseDown', spot.x, spot.y); await sleep(30);
  mouse('mouseMove', spot.x, spot.y - 200, { modifiers: ['leftButtonDown'] }); await sleep(30);
  mouse('mouseUp', spot.x, spot.y - 200); await sleep(60);
  for (const dx of [0, 15, 40, 60]) { mouse('mouseMove', spot.x + dx, spot.y); await sleep(30); }
  check('滑鼠只是經過片段，不會變成換順序', !(await sorter()));
  if (await sorter()) return;
  // 真的在拖的時候，按 Esc 或切到別的視窗都要能離開，順序不變。
  const kept = JSON.stringify((await saved()).clips.map((c) => c.id));
  for (const [name, leave] of [['Esc', () => key('Escape')], ['切到別的視窗', () => js('window.dispatchEvent(new Event("blur"))')]]) {
    mouse('mouseMove', spot.x, spot.y); mouse('mouseDown', spot.x, spot.y);
    for (const dx of [10, 30, 60, 90]) { mouse('mouseMove', spot.x + dx, spot.y, { modifiers: ['leftButtonDown'] }); await sleep(30); }
    const lifted = await sorter();
    await leave();
    await sleep(100);
    check(`拖到一半${name}可以離開，順序不變`, lifted && !(await sorter()) && JSON.stringify((await saved()).clips.map((c) => c.id)) === kept, [lifted, await sorter()]);
    mouse('mouseUp', spot.x + 90, spot.y); await sleep(100);
  }

  // 框選字幕，一起移動、刪除、復原。
  await deselect();
  await seek(1);
  const picked = () => js('return document.querySelectorAll(".item.marked").length');
  const lane0 = await js('const r = document.querySelector(".lane.caption").getBoundingClientRect(); const t = document.querySelector(".timeline").getBoundingClientRect(); return { left: t.x, right: t.right, top: r.y, bottom: r.bottom - 1 }');
  const zero = await js('return document.querySelector(".rail").getBoundingClientRect().left');
  mouse('mouseMove', zero - 20, lane0.bottom); mouse('mouseDown', zero - 20, lane0.bottom);
  const edge = lane0.right - 8;
  for (let i = 1; i <= 8; i++) { mouse('mouseMove', zero - 20 + ((edge - zero + 20) * i) / 8, lane0.bottom - ((lane0.bottom - lane0.top - 2) * i) / 8, { modifiers: ['leftButtonDown'] }); await sleep(20); }
  await until('document.querySelectorAll(".item.marked").length === 3', '拖到邊緣會自動捲動，框到畫面外的字幕');
  await shot('50_框選字幕');
  mouse('mouseUp', edge, lane0.top + 6); await sleep(150);
  check('框選全部字幕，放開後還選著', await picked() === 3, await picked());
  await seek(3);
  const some = await place('[...document.querySelectorAll(".item.marked .item-label")][1]');
  const start0 = await starts('caption');
  await drag(some, 60);
  const start1 = await starts('caption');
  check('一起往後移約 1 秒', start1.every((t, i) => Math.abs(t - start0[i] - 1) < 0.1) && await picked() === 3, [start0, start1]);
  await drag(await place('[...document.querySelectorAll(".item.marked .item-label")][1]'), -170);
  const start2 = await starts('caption');
  check('往前移到開頭就停，間距不變', start2[0] === 0 && Math.abs((start2[2] - start2[0]) - (start0[2] - start0[0])) < 0.02, start2);
  await key('Backspace');
  check('一起刪除', (await saved()).items.length === 0);
  await press('復原');
  check('刪除可以一次復原', (await saved()).items.length === 3);
  await key('a', [process.platform === 'darwin' ? 'cmd' : 'ctrl']);
  check('快捷鍵全選字幕', await picked() === 3, await picked());
  await key('Escape');
  check('Esc 取消選取', await picked() === 0);
  await press('字幕');
  await press('全選');
  await shot('51_全選字幕');
  check('面板的全選按鈕', await picked() === 3 && await js(`return !!(${byName('刪除 3 個')})`), await picked());
  await press('取消選取');
  await closePanel();
  for (let i = 0; i < 2; i++) await key('z', [process.platform === 'darwin' ? 'cmd' : 'ctrl']);
  check('移動各算一步復原', JSON.stringify(await starts('caption')) === JSON.stringify(start0), [start0, await starts('caption')]);

  // 觸控換順序。
  await deselect();
  await seek(9);
  const order = (await saved()).clips.map((c) => c.id);
  const first = await js('const r = document.querySelector(".clip").getBoundingClientRect(); return { x: Math.min(r.right - 60, innerWidth / 2 - 60), y: r.y + 30 }');
  await touchDrag(first, 70, 400);
  const moved = await saved();
  check('手指長按片段可以換順序', moved.clips[0].id === order[1], [order, moved.clips.map((c) => c.id)]);
  check('換順序時字幕跟著原本的畫面', (await starts('caption'))[0] > 6, await starts('caption'));
  await press('復原');

  // 觸控滑動空白處只捲動，不取消選取。
  await seek(3);
  await click('document.querySelectorAll(".lane.caption .item")[1]');
  const lane = await js('const r = document.querySelector(".timeline").getBoundingClientRect(); return { x: innerWidth / 2 + 40, y: r.bottom - 14 }');
  await touchDrag(lane, -90);
  check('滑動時間軸不會取消選取', await js('return !!document.querySelector(".item.on")'));
  await seek(3);
  const item = await place('document.querySelector(".item.on .item-label")');
  const was = (await starts('caption'))[1];
  await touchDrag(item, 45);
  const now = (await starts('caption'))[1];
  check('手指拖得動選取的字幕', Math.abs(now - was - 45 / 60) < 0.2, [was, now]);

  // 影片被選取時，點上面的文字要選到文字。
  await deselect();
  await seek(1);
  await press('文字');
  await until('document.activeElement.matches("textarea")', '文字');
  await closePanel();
  await click('document.querySelector(".clip")');
  const middle = await js('const r = document.querySelector(".screen").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }');
  await seek(1.5);
  await clickAt(middle.x, middle.y);
  check('點得到疊在影片上的文字', await js('return !!document.querySelector(".lane.text .item.on")'));

  // 播放中刪左側：畫面照走、只留一份聲音、時間不會亂跳。
  await deselect();
  await seek(2);
  await press('播放');
  await sleep(500);
  await key('q');
  await sleep(900);
  await press('暫停');
  const at = await js('return parseFloat(document.querySelector(".time b").innerText.split(":")[1])');
  check('播放中刪左側，從新的開頭接著播', at > 0.3 && at < 2, at);

  // 轉場不會讓後面的字幕錯位。
  const caption = await starts('caption');
  await click('document.querySelector(".joint")');
  await press('淡化');
  const last = (await saved()).clips;
  check('加轉場後，同一段裡的字幕不動', !!last[0].transition && JSON.stringify(await starts('caption')) === JSON.stringify(caption), [caption, await starts('caption')]);
}

async function extras() {
  await open('海邊.mp4', '公園.mp4');
  await deselect();
  await seek(1);
  await press('貼紙');
  await shot('40_貼紙');
  await click('document.querySelector(".stickers button")');
  await sleep(300);
  await until('document.querySelector(".lane.sticker .item")', '貼紙');
  await closePanel();
  await tool('關鍵影格');
  await press('在這裡加一格');
  await seek(2);
  const box = await place('document.querySelector(".box")');
  await drag(box, 40, 60);
  const keys = (await saved()).items[0].keyframes;
  check('關鍵影格：移動後自動多一格', keys.length === 2 && keys[1].values.y > keys[0].values.y, keys);
  await shot('41_關鍵影格');
  await closePanel();
  await deselect();
  await tool('音樂');
  await click('document.querySelector(\'.sounds [aria-label^="加入"]\')');
  await until('document.querySelector(".lane.sound .item[data-id]")', '音效');
  check('音效存進專案資料夾', Object.values((await saved()).media).some((m) => m.location.startsWith('project:')));
  await closePanel();
  await deselect();
  await seek(1);
  await tool('畫筆');
  const paper = await place('document.querySelector(".paper")');
  const middle = () => js('const r = document.querySelector(".screen").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }');
  await drag({ x: paper.x - 40, y: paper.y }, 80, 50);
  await press('放上去');
  await until('document.querySelectorAll(".lane.sticker .item").length === 2', '塗鴉');
  const doodle = (await saved()).items.at(-1);
  const drawn = await js('const r = document.querySelector(".box").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }');
  check('塗鴉放在原本畫的位置和大小', doodle.assetId.startsWith('media:') && Math.abs(drawn.x - (await middle()).x) < 5 && Math.abs(drawn.y - (await middle()).y - 25) < 5 && drawn.w > 78 && drawn.w < 110, [drawn, paper]);
  await shot('44_塗鴉');
  await closePanel();
  await deselect();
  await tool('主題');
  const looks = async () => (await saved()).clips.map((c) => [c.filter?.id, c.transition?.id]);
  const framed = () => js('return [...document.querySelectorAll(".themes .on b")].map((b) => b.innerText).join()');
  const plain = JSON.stringify(await looks());
  check('還沒套用時框住「原本的樣子」', await framed() === '原本的樣子', await framed());
  const theme = (name) => click(`[...document.querySelectorAll(".themes button")].find((b) => b.innerText.includes("${name}"))`);
  await theme('日常');
  check('套用主題，選到的會框起來', (await saved()).clips.every((c) => c.filter && c.transition) && await framed() === '日常', await framed());
  await theme('回憶');
  await until('[...document.querySelectorAll(".themes i")].every((i) => i.style.backgroundImage)', '主題小圖');
  await shot('46_主題');
  await theme('原本的樣子');
  check('換過幾個主題還是能回到原本的樣子', JSON.stringify(await looks()) === plain && await framed() === '原本的樣子', [await looks(), plain]);
  await theme('日常');
  await closePanel();
  await seek(0);
  await tool('錄旁白');
  // 用合成的聲音代替麥克風，不觸發系統的權限詢問。
  await js('const c = new AudioContext(); const o = c.createOscillator(); const d = c.createMediaStreamDestination(); o.connect(d); o.start(); navigator.mediaDevices.getUserMedia = async () => d.stream;');
  await press('開始錄音');
  await until(`${byName('停止錄音')}`, '錄音中');
  const recording = Date.now();
  await sleep(1800);
  await shot('42_錄旁白');
  await press('停止錄音');
  const recorded = (Date.now() - recording) * 1000;
  await until('[...document.querySelectorAll(".lane.sound .item[data-id]")].some((i) => i.innerText.includes("旁白"))', '旁白');
  const voice = (await saved()).items.find((i) => i.type === 'voice');
  check('旁白從原本的位置開始，長度接近', voice.start < 1e5 && Math.abs(voice.duration - recorded) < 0.6e6, [voice.start, voice.duration, recorded]);
  await closePanel();
  await deselect();
  await seek(0.2);
  await press('文字');
  await until('document.querySelectorAll(".fonts button").length > 1', '字型');
  picks = ['測試字型.ttf'];
  await click('[...document.querySelectorAll(".fonts button")].at(-1)');
  await sleep(700);
  check('匯入字型並套用', (await saved()).fonts?.length === 1 && (await saved()).items.find((i) => i.type === 'text').style.font === (await saved()).fonts[0].family);
  await closePanel();
  await click('document.querySelector(".clip")');
  await tool('濾鏡');
  picks = ['反相.cube'];
  await press('匯入 .cube');
  await sleep(500);
  check('匯入濾鏡並套用', (await saved()).luts?.length === 1 && (await saved()).clips[0].filter.id === (await saved()).luts[0].id);
  await closePanel();
  const framing = async () => (await saved()).clips.map((c) => JSON.stringify(c.transform));
  const plainFrames = await framing();
  await tool('左右翻轉');
  await tool('轉 90 度');
  await tool('全部這樣擺');
  const same = await framing();
  check('畫面調整套用到全部片段', new Set(same).size === 1 && JSON.parse(same[1]).rotation === 90 && JSON.parse(same[1]).flip, same);
  await shot('47_全部這樣擺');
  await press('復原');
  check('一次復原，其他片段就回來', (await framing())[1] === plainFrames[1] && (await framing())[0] !== plainFrames[0], await framing());
  await tool('還原位置');
  await tool('倒放');
  await tool('定格');
  check('倒放和定格', (await saved()).clips.some((c) => c.reverse) && (await saved()).clips.some((c) => c.freezeAt !== undefined));
  const original = await saved();
  await press('回到我的影片');
  await until('document.querySelector(".card img")', '首頁');
  await press('更多');
  await shot('43_專案選單');
  await press('整包備份');
  await until('document.querySelector("dialog .path")', '備份完成', 20000);
  await shot('44_備份完成');
  const path = await js('return document.querySelector("dialog .path").innerText');
  check('備份完成會講清楚存在哪裡，檔案真的在那裡', path.endsWith('.zip') && (await stat(path)).size > 0, path);
  await press('完成');
  check('匯入備份的滑鼠說明', (await hover(byName('匯入備份'))).startsWith('匯入備份：'));
  await shot('45_滑鼠說明');
  check('設定的滑鼠說明', (await hover(byName('設定'))).startsWith('設定：'));
  const [zip] = (await readdir(join(out, 'exports'))).filter((f) => f.endsWith('.zip'));
  picks = [zip];
  mediaAt = join(out, 'exports');
  await press('匯入備份');
  await until('document.querySelectorAll(".card").length === 2', '匯入備份', 20000);
  check('匯入備份從上次存備份的資料夾開始找', asking.defaultPath === join(out, 'exports'), asking);
  const folders = await readdir(root);
  const copies = await Promise.all(folders.map(async (f) => JSON.parse(await readFile(join(root, f, 'project.json'), 'utf8'))));
  const other = copies.find((c) => c.id !== original.id);
  check('備份匯入後內容相同，素材都在資料夾裡', other.clips.length === original.clips.length && other.items.length === original.items.length && Object.values(other.media).every((m) => m.location.startsWith('project:')));
  await click('document.querySelector(".cover")');
  await until('document.querySelector(".clip")', '開啟匯入的專案');
  await sleep(800);
  check('匯入的專案素材都打得開', !(await js('return !!document.querySelector(".missing")')));
  const tips = [];
  for (const name of ['回到我的影片', '播放', '復原', '重做', '全螢幕預覽', '加入影片或照片']) if (await hover(byName(name)) !== name) tips.push(name);
  check('編輯畫面的圖示按鈕都有滑鼠說明，還不能按的也有', !tips.length, tips);
  check('有寫字的按鈕不重複說明', await hover(byName('輸出')) === '');
}

async function layers() {
  await js('localStorage.removeItem("settings")');
  await open('海邊.mp4', '公園.mp4');
  await deselect();
  const groups = async () => (await saved()).tracks.filter((t) => t.kind === 'caption');
  const rows = () => js('return [...document.querySelectorAll(".lane-head")].map((h) => h.ariaLabel.replace("軌道", ""))');
  const coords = () => js('return document.querySelector(".coords")?.innerText ?? ""');

  // 一次放兩個檔案，各成一組，先疊在同一個位置。
  await drop('字幕.srt', '英文.srt');
  await until('document.querySelectorAll(".group-tab").length === 2', '兩組字幕');
  let g = await groups();
  check('一次放兩個字幕檔，各成一組，名字用檔名，位置一樣', g.map((t) => t.name).join() === '字幕,英文' && JSON.stringify(g[0].position) === JSON.stringify(g[1].position) && (await starts('caption')).length === 6, g);
  await closePanel();
  await seek(1);
  check('時間軸一組一條', JSON.stringify(await rows()) === '["英文","字幕"]', await rows());

  // 選英文那一組，在畫面上拖一句，整組移動，另一組不動；兩組疊在一起也要拖到選的那組。
  await click('[...document.querySelectorAll(".lane.caption")][1].querySelector(".item")');
  check('選到字幕會顯示坐標', (await coords()).includes('X 540') && (await coords()).includes('Y 1760'), await coords());
  await drag(await place('document.querySelector(".box")'), 0, phone ? -60 : -120);
  g = await groups();
  check('拖一句，整組一起移動，另一組不動', g[0].position.y < 0.85 && g[1].position.y > 0.9, g.map((t) => t.position));
  const y = g[0].position.y * 1920;
  check('拖完停在整數像素，左右還是置中', Math.abs(y - Math.round(y)) < 1e-6 && g[0].position.x === 0.5, y);
  await shot('60_兩組字幕');

  // 打數字、方向鍵、常用位置。
  await tool('位置');
  const type = async (name, value) => { await click(`document.querySelector('[aria-label="${name} 坐標"]')`); await js('document.activeElement.select()'); await win.webContents.insertText(String(value)); await key('Enter'); await sleep(150); };
  await type('Y', 900);
  const where = async (i) => { const p = (await groups())[i].position; return [Math.round(p.x * 10800) / 10, Math.round(p.y * 19200) / 10]; };
  check('打數字就到那個坐標', JSON.stringify(await where(0)) === '[540,900]', await where(0));
  await key('Down'); await key('Right', ['shift']);
  check('方向鍵移 1 像素，加 Shift 移 10 像素', JSON.stringify(await where(0)) === '[550,901]', await where(0));
  await press('存下現在的位置');
  await shot('61_位置');
  await press('回到預設位置');
  check('回到預設位置', JSON.stringify(await where(0)) === '[540,1760]', await where(0));
  await click('document.querySelector(".saved .chip")');
  check('套用常用位置', JSON.stringify(await where(0)) === '[550,901]', await where(0));
  await press('左上角');
  check('換基準點，畫面上的位置不動', Math.abs((await groups())[0].position.y * 1920 - 760) < 60 && (await groups())[0].anchor === 'topleft', (await groups())[0]);
  await press('復原');
  await closePanel();

  // 已經有字幕時再放一個：先問；三組滿了只能選換掉。
  await deselect();
  await drop('英文.srt');
  await until('document.querySelector(".choices")', '問要放到哪裡');
  await shot('62_問放哪一組');
  await press('多加一組');
  await sleep(200);
  check('多加一組，現在三組', (await groups()).length === 3);
  await drop('字幕.srt');
  await until('document.querySelector(".choices")', '再問一次');
  check('滿三組就只能選換掉', !(await js(`return !!(${byName('多加一組')})`)) && await js('return document.querySelectorAll(".choices button").length') === 4);
  await press('取消');
  await press('刪掉這一組');
  await sleep(200);
  check('整組刪掉，其他組不動', (await groups()).length === 2 && (await starts('caption')).length === 6);
  await press('先藏起來，預覽和輸出都不會出現');
  check('整組可以藏起來', (await groups()).some((t) => t.hidden));
  await press('顯示這一組');
  await closePanel();

  // 貼紙拖到字幕上面。
  await deselect();
  await seek(1);
  await press('貼紙');
  await click('document.querySelector(".stickers button")');
  await closePanel();
  check('新貼紙在字幕下面', (await rows()).at(-1) === '貼紙', await rows());
  const names = await rows();
  const head = await place('[...document.querySelectorAll(".lane-head")].at(-1)');
  await drag(head, 0, -37 * 2);
  await sleep(150);
  check('把貼紙軌道拖到最上面', (await rows())[0] === '貼紙' && (await saved()).tracks.at(-1).kind === 'sticker', [names, await rows()]);
  await shot('63_貼紙在最上面');
  await press('復原');
  check('換順序可以復原', JSON.stringify(await rows()) === JSON.stringify(names), await rows());
  const near = await place('[...document.querySelectorAll(".lane-head")].at(-1)');
  mouse('mouseMove', near.x, near.y); mouse('mouseDown', near.x, near.y);
  for (const dy of [-10, -30, -60]) { mouse('mouseMove', near.x, near.y + dy, { modifiers: ['leftButtonDown'] }); await sleep(30); }
  await key('Escape');
  mouse('mouseUp', near.x, near.y - 60); await sleep(100);
  check('拖到一半按 Esc 不會換', JSON.stringify(await rows()) === JSON.stringify(names));

  // 複製貼上：樣式和位置一樣，時間在播放線。
  const command = process.platform === 'darwin' ? 'cmd' : 'ctrl';
  await click('document.querySelector(".lane.sticker .item")');
  await press('複製');
  await seek(8);
  await press('貼上');
  await sleep(200);
  const stickers = (await saved()).items.filter((i) => i.type === 'sticker').sort((a, b) => a.start - b.start);
  check('貼紙貼到播放線上，內容和位置一樣，還在同一條軌道', stickers.length === 2 && Math.abs(stickers[1].start / 1e6 - 8) < 0.1 && stickers[1].assetId === stickers[0].assetId && JSON.stringify(stickers[1].transform) === JSON.stringify(stickers[0].transform) && stickers[1].track === stickers[0].track, stickers);
  await deselect();
  await click('[...document.querySelectorAll(".lane-head")][0]');
  await key('a', [command]);
  await key('c', [command]);
  await closePanel();
  await seek(10);
  const count = (await starts('caption')).length;
  await key('v', [command]);
  await sleep(200);
  const pasted = await js('return document.querySelectorAll(".item.marked").length');
  check('一次複製整組字幕，間隔不變', pasted === 3 && (await starts('caption')).length === count + 3, [pasted, await starts('caption')]);
  await press('復原');
  await deselect();
  await click('document.querySelectorAll(".clip")[1]');
  await key('c', [command]); await key('v', [command]);
  check('影片片段也能複製貼上', (await saved()).clips.length === 3);
  await press('復原');
  const last = await saved();
  await press('回到我的影片');
  await until('document.querySelector(".card")', '首頁');
  await press('新影片');
  await until('document.querySelector(".start")', '第二支影片');
  picks = ['公園.mp4'];
  await click('document.querySelector(".start")');
  await until('document.querySelector(".clip")', '加入影片');
  await press('貼上');
  await until('document.querySelectorAll(".clip").length === 2', '貼到另一支影片');
  await sleep(500);
  check('可以貼到另一支影片，素材打得開', !(await js('return !!document.querySelector(".missing")')) && last.clips.length === 2);
}

async function sound() {
  await press('設定');
  await press('下載Whisper 小');
  await until(`${byName('刪除Whisper 小')}`, '模型下載完成', 20000);
  await click('[...document.querySelectorAll(".model-pick")].find((b) => b.innerText.includes("Whisper 小"))');
  await press('完成');
  await open('海邊.mp4', '人.mp4', '公園.mp4');
  await deselect();
  const left = (what) => js(`return [...document.querySelectorAll(${JSON.stringify(what)})].map((x) => Math.round(x.offsetLeft))`);
  const linked = () => left('.lane.linked .item');
  const voices = async () => (await saved()).items.filter((i) => i.type === 'voice');
  let clips = await left('.clip');
  check('影片加進來，有聲音的自動多一條音軌，位置對齊；沒有聲音的不會有', JSON.stringify(await linked()) === JSON.stringify([clips[0], clips[2]]), [clips, await linked()]);
  await until('document.querySelector(".lane.linked .wave path")?.getAttribute("d").split("V").some((p) => Number(p.split("M")[0]) > 56)', '波形');
  await seek(4);
  await key('s');
  clips = await left('.clip');
  check('切開影片，音軌跟著切開', (await linked()).length === 3 && (await linked())[1] === clips[1], [clips, await linked()]);
  await press('復原');
  await deselect();

  // 選起來拖動，就獨立出來。
  await click('document.querySelector(".lane.linked .item")');
  check('點音軌會選到聲音，不是影片', await js(`return !!(${byName('聽寫字幕')}) && !document.querySelector(".clip.on") && !document.querySelector(".box")`));
  await shot('70_影片的音軌');
  await drag(await place('document.querySelector(".lane.linked .item.on .item-label")'), 90);
  let v = await voices();
  check('拖動之後變成獨立的一段，影片本身靜音', v.length === 1 && Math.abs(v[0].start / 1e6 - 1.5) < 0.1 && (await saved()).clips[0].muted && (await linked()).length === 1, v);
  check('拖完還選著那一段，可以接著改', await js('return !!document.querySelector(".lane.sound .item[data-id].on")'));
  await shot('71_獨立的聲音');
  await press('復原');
  check('一次復原就接回影片', (await voices()).length === 0 && !(await saved()).clips[0].muted && (await linked()).length === 2);
  await deselect();
  await seek(8);
  await click('document.querySelector(".lane.linked .item")');
  await drag(await place('document.querySelector(".lane.linked .item.on .grip.right")'), -120);
  v = await voices();
  check('拉音軌的尾巴，只剪聲音不剪畫面', v.length === 1 && v[0].duration / 1e6 < 7.6 && v[0].duration / 1e6 > 6 && (await saved()).clips[0].out === 9e6, v[0]?.duration);
  await press('復原');
  await deselect();
  await seek(3);
  await click('document.querySelector(".lane.linked .item")');
  await key('s');
  check('只切聲音，影片不動', (await voices()).length === 2 && (await saved()).clips.length === 3, (await voices()).length);
  await press('復原');
  await deselect();
  await click('document.querySelector(".lane.linked .item")');
  await press('拿掉聲音');
  check('可以只拿掉聲音，畫面還在', (await linked()).length === 1 && (await saved()).clips.length === 3);
  await press('復原');
  await deselect();

  // 另外放一個錄音，只聽寫那一條。
  await seek(0);
  await drop('說話錄音.m4a');
  await until('document.querySelector(".lane.sound .item[data-id]")', '拖進錄音');
  await sleep(500);
  await click('document.querySelector(".lane.sound .item[data-id]")');
  await press('聽寫字幕');
  await until('document.querySelector(".source")', '選要聽哪一條');
  const heard = () => js('return [...document.querySelectorAll(".source.on")].map((b) => b.innerText.trim()).join()');
  check('點了哪條音軌就先選那一條', await heard() === '說話錄音.m4a', await heard());
  await shot('72_要聽哪一條');
  await press('開始');
  await until('document.querySelectorAll(".caption-list li").length > 0', '聽寫完成', 60000);
  const lines = (await saved()).items.filter((i) => i.type === 'caption').map((i) => i.text).join('');
  check('從那條音軌聽寫出字幕', lines.includes('捷運'), lines);

  // 外框可以選沒有。
  await press('樣式');
  const stroke = async () => (await saved()).tracks.find((t) => t.kind === 'caption').style.stroke;
  const before = await stroke();
  await press('沒有外框');
  check('字幕可以選沒有外框', !!before && await stroke() === undefined && await js('return document.querySelector(".colors .none").classList.contains("on")'), [before, await stroke()]);
  await js('document.querySelector(".colors .none").scrollIntoView({ block: "center" })');
  await shot('73_沒有外框');
  await click('document.querySelector(\'[aria-label="外框顏色"] [aria-label="紅色"]\')');
  check('再選顏色，外框就回來', (await stroke())?.color === '#e5484d' && (await stroke()).width > 0, await stroke());

  // 陰影和底色單獨調；調陰影時字不能跑掉。
  const style = async () => (await saved()).tracks.find((t) => t.kind === 'caption').style;
  const color = (label, name) => click(`document.querySelector('[aria-label="${label}"] [aria-label="${name}"]')`);
  const slide = async (label, value) => { await js(`const i = document.querySelector('input[aria-label="${label}"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${value}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));`); await sleep(200); };
  const frame = () => js('const r = document.querySelector(".box").getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round)');
  const sliders = () => js('return [...document.querySelectorAll(".slider-label")].map((s) => s.innerText).filter((s) => /陰影|底色/.test(s)).length');
  await closePanel();
  await click('document.querySelector(".lane.caption .item")');
  await tool('樣式');
  check('沒有陰影和底色時，不顯示它們的滑桿', await sliders() === 0, await sliders());
  const still = await frame();
  await color('陰影顏色', '藍色');
  await slide('陰影模糊', 0.5);
  await slide('陰影距離', 0.3);
  await slide('陰影濃度', 0.9);
  const cast = (await style()).shadow;
  check('陰影可以單獨調顏色、濃度、模糊、距離', cast.color === 'rgba(140,199,240,0.9)' && cast.blur === 0.5 && Math.abs(Math.hypot(cast.x, cast.y) - 0.3) < 1e-6, cast);
  check('調陰影時，字的位置不動', JSON.stringify(await frame()) === JSON.stringify(still), [still, await frame()]);
  await color('底色', '黃色');
  await slide('底色濃度', 0.6);
  await slide('底色圓角', 0.1);
  await slide('底色大小', 0.8);
  const plate = (await style()).background;
  check('底色可以單獨調顏色、濃度、圓角、大小', plate.color === 'rgba(247,215,116,0.6)' && plate.radius === 0.1 && plate.padding === 0.8 && (await frame())[3] > still[3] + 4, [plate, still, await frame()]);
  await shot('74_陰影和底色');
  await click('document.querySelector(\'[aria-label="陰影顏色"] .none\')');
  await click('document.querySelector(\'[aria-label="底色"] .none\')');
  check('陰影和底色都可以不要', (await style()).shadow === undefined && (await style()).background === undefined && JSON.stringify(await frame()) === JSON.stringify(still), await style());
}

async function flow() {
  await rm(root, { recursive: true, force: true });
  await rm(join(out, 'exports'), { recursive: true, force: true });
  for (const old of ['models', 'claude.key']) await rm(join(out, 'profile', old), { recursive: true, force: true });
  await mkdir(join(out, 'exports'), { recursive: true });
  win = await start({ root, exportDir: join(out, 'exports'), dialogs, cipher, connect, fetchModel, microphone: () => true, size: phone ? { width: 390, height: 844 } : { width: 1360, height: 860 } });
  // 視窗不在最前面時不會有焦點事件，模擬成使用中的視窗。
  win.webContents.debugger.attach();
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error('主控台：', e.message); });
  await until('document.fonts.status === "loaded" && document.querySelector(".new-card")', '首頁');
  if (part !== 'basic') { await ({ speech, vision, extras, long, gestures, layers, sound })[part](); return; }
  await shot('01_空的首頁');

  await press('新影片');
  await until('document.querySelector(".start")', '空專案');
  await shot('02_新專案');
  picks = ['海邊.mp4', '公園.mp4', '傍晚.mp4'];
  await click('document.querySelector(".start")');
  await until('document.querySelectorAll(".clip").length === 3', '匯入三段');
  await sleep(1200);
  check('匯入三段，總長 24 秒', (await saved()).clips.length === 3 && await js('return document.querySelector(".time").innerText.includes("0:24")'), await js('return document.querySelector(".time").innerText'));
  await seek(4);
  await click('document.querySelector(".clip")');
  await shot('03_選取片段');
  await tool('分割');
  check('分割後四段', (await saved()).clips.length === 4);
  await press('復原');
  check('復原後三段', (await saved()).clips.length === 3);
  await press('重做');
  await click('document.querySelectorAll(".clip")[1]');

  const grip = await place('document.querySelector(".clip.on .grip.right")');
  const before = (await saved()).clips[1];
  await drag({ x: grip.x - 9, y: grip.y }, -60);
  const after = (await saved()).clips[1];
  check('拖右邊把手剪短約 1 秒', Math.abs((before.out - after.out) / 1e6 - 1) < 0.25, [before.out, after.out]);
  await key('z', [process.platform === 'darwin' ? 'cmd' : 'ctrl']);
  check('拖曳只算一步復原', (await saved()).clips[1].out === before.out, (await saved()).clips[1].out);

  await seek(2);
  await click('document.querySelector(".clip")');
  await tool('濾鏡');
  await until('[...document.querySelectorAll(".filters i")].filter((i) => i.style.backgroundImage).length > 10', '濾鏡縮圖');
  await click('[...document.querySelectorAll(".filters button")].find((b) => b.innerText.trim() === "底片")');
  check('套用濾鏡', (await saved()).clips[0].filter?.id === 'film');
  await shot('04_濾鏡');
  await closePanel();
  await tool('調色');
  await shot('05_調色');
  await closePanel();

  await click('document.querySelectorAll(".joint")[1]');
  await press('流動');
  check('加入轉場', !!(await saved()).clips.some((c) => c.transition?.id === 'CrossWarp'));
  await shot('06_轉場');
  await closePanel();

  await js('document.querySelector(".content").dispatchEvent(new MouseEvent("click", { bubbles: true }))');
  await seek(0.3);
  await press('文字');
  await until('document.activeElement.matches("textarea")', '文字輸入框');
  await win.webContents.insertText('小魚的海邊日記');
  await sleep(200);
  await press('可愛跳出');
  await sleep(400);
  await press('暫停');
  const styled = (await saved()).items.find((i) => i.type === 'text');
  check('套用文字模板', styled.animateIn?.id === 'spin' && styled.animateLoop?.id === 'swing' && styled.style.size === 0.13, styled);
  await press('復原');
  await seek(0.3);
  check('打字取代預設文字', (await saved()).items.find((i) => i.type === 'text')?.text === '小魚的海邊日記', (await saved()).items);
  const box = await place('document.querySelector(".box")');
  await drag(box, 0, phone ? -90 : -110);
  const moved = (await saved()).items.find((i) => i.type === 'text');
  check('在預覽上拖動文字，水平吸附置中', moved.transform.y < 0.45 && moved.transform.x === 0.5, moved.transform);
  await shot('07_文字');
  await closePanel();

  await js('document.querySelector(".content").dispatchEvent(new MouseEvent("click", { bubbles: true }))');
  await press('字幕');
  picks = ['字幕.srt'];
  await press('匯入 SRT');
  await until('document.querySelectorAll(".caption-list li").length === 3', '字幕清單');
  await press('跳到 0:02.6');
  await sleep(200);
  check('點字幕的時間會跳過去', await js('return document.querySelector(".time b").innerText') === '0:02.6', await js('return [document.querySelector(".time b").innerText, document.querySelector(".scroll").scrollLeft]'));
  await shot('08_字幕清單');
  await closePanel();
  picks = ['輕快的歌.m4a'];
  await seek(0);
  await press('音樂');
  await press('從檔案加入');
  await until('document.querySelector(".lane.sound .item[data-id]")', '音樂');
  await sleep(500);
  await js('document.querySelector(".content").dispatchEvent(new MouseEvent("click", { bubbles: true }))');
  await tool('比例');
  await click('[...document.querySelectorAll(".ratios button")].find((b) => b.innerText.trim() === "9:16")');
  await press('模糊畫面');
  await shot('09_比例');
  await closePanel();
  await seek(3);
  await shot('10_編輯主畫面');

  const clockNow = () => js('return document.querySelector(".time b").innerText');
  const length = async () => { const p = await saved(); return p.clips.reduce((t, c, i) => t + (c.out - c.in) / c.speed - (i < p.clips.length - 1 ? c.transition?.duration ?? 0 : 0), 0) / 1e6; };
  await press('播放');
  await sleep(500);
  await press('跳到結尾');
  await sleep(300);
  const [, last10] = (await clockNow()).split(':').map(Number);
  check('跳到結尾，並停止播放', Math.abs(last10 - (await length()) % 60) < 0.15 && await js(`return !!(${byName('播放')})`), [await clockNow(), await length()]);
  await shot('10_結尾');
  await press('跳到開頭');
  check('跳到開頭', await clockNow() === '0:00.0', await clockNow());
  await key('End'); await key('Home');
  check('鍵盤的 Home、End 也一樣', await clockNow() === '0:00.0', await clockNow());
  await press('播放');
  // 藍牙耳機的聲音會晚到，畫面會等聲音才開始走，走動之後再量。
  await sleep(800);
  const a = await js('return [performance.now(), parseFloat(document.querySelector(".time b").innerText.split(":")[1])]');
  await sleep(2500);
  const b = await js('return [performance.now(), parseFloat(document.querySelector(".time b").innerText.split(":")[1])]');
  await press('暫停');
  const rate = (b[1] - a[1]) / ((b[0] - a[0]) / 1000);
  check('播放速度接近即時', rate > 0.9 && rate < 1.12, rate);

  await press('輸出');
  await shot('11_輸出');
  await press('開始輸出');
  await until('document.querySelector(".progress")', '進度');
  await sleep(700);
  await shot('12_輸出中');
  await until('document.querySelector(".finished")', '輸出完成', 40000);
  const [movie] = await readdir(join(out, 'exports'));
  check('輸出檔存在，沒有留下暫存檔', movie?.endsWith('.mp4') && (await stat(join(out, 'exports', movie))).size > 1e6, movie);
  await shot('13_輸出完成');
  await click('document.querySelector(".dialog .button.primary")');

  const last = await saved();
  await press('回到我的影片');
  await until('document.querySelector(".card img")', '首頁封面');
  await shot('14_首頁');
  await click('document.querySelector(".cover")');
  await until('document.querySelectorAll(".clip").length === 4', '重新開啟');
  check('重開後內容相同', JSON.stringify((await saved()).items) === JSON.stringify(last.items));

  // 素材被搬走：要提示、其他部分照常，指定新位置後恢復。
  await rename(join(media, '海邊.mp4'), join(media, '搬走.mp4'));
  try {
    await press('回到我的影片');
    await click('document.querySelector(".cover")');
    await until('document.querySelector(".missing")', '缺素材提示');
    check('素材不見時有提示，時間軸仍在', await js('return document.querySelectorAll(".clip").length === 4'));
    await shot('15_找不到素材');
    picks = ['搬走.mp4'];
    await press('重新指定位置');
    await until('!document.querySelector(".missing")', '重新指定後恢復');
    check('重新指定位置後恢復', true);
  } finally { await rename(join(media, '搬走.mp4'), join(media, '海邊.mp4')); }
}

app.whenReady().then(flow).catch(async (e) => { results.push(`NG ${e.message}`); if (win) await shot(`99_失敗_${part}`).catch(() => {}); }).finally(() => {
  check('每個沒寫字的按鈕都有名稱', !unnamed.size, [...unnamed]);
  clearTimeout(limit);
  console.log(results.join('\n'));
  app.exit(results.some((r) => r.startsWith('NG')) ? 1 : 0);
});
