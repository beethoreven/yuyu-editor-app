// YUYU_EDITOR_TARGET=probe 時包的是相容性檢查頁，不是正式的 App。
const probe = process.env.YUYU_EDITOR_TARGET === 'probe';

export default {
  appId: 'com.beethoreven.yuyueditor',
  appName: '羽瑜影音',
  // 不記錄外掛的呼叫內容，金鑰和字幕才不會出現在系統紀錄裡。
  loggingBehavior: 'none',
  webDir: probe ? 'dist/probe' : 'dist/app',
  // 沒有用到的內建外掛。第一個會由原生層連到任何網址，不受網頁的連線限制管。
  plugins: { CapacitorHttp: { disabled: true }, CapacitorCookies: { disabled: true } },
  android: {
    // 背景的網頁程式由自己的外掛全部擋掉，不要讓 Capacitor 接手。
    resolveServiceWorkerRequests: false,
    // 檢查頁本來就是拿來看舊手機行不行的，不擋版本，也要能從電腦檢視。
    ...(!probe && {
      // 時間軸用到 Map.groupBy，117 版才有。太舊的會改開 errorPath 的說明，不會只看到黑畫面。
      minWebViewVersion: 117,
      webContentsDebuggingEnabled: false,
    }),
  },
  ...(!probe && { server: { errorPath: 'update_webview.html' } }),
};
