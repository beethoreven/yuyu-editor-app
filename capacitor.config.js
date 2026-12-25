// YUYU_EDITOR_TARGET=probe 時包的是相容性檢查頁，不是正式的 App。
const probe = process.env.YUYU_EDITOR_TARGET === 'probe';

export default {
  appId: 'com.beethoreven.yuyueditor',
  appName: '羽瑜影音',
  // 不記錄外掛的呼叫內容，金鑰和字幕才不會出現在系統紀錄裡。
  loggingBehavior: 'none',
  webDir: probe ? 'dist/probe' : 'dist/app',
};
