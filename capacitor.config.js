// YUYU_EDITOR_TARGET=probe 時包的是相容性檢查頁，不是正式的 App。
const probe = process.env.YUYU_EDITOR_TARGET === 'probe';

export default {
  appId: 'com.beethoreven.yuyueditor',
  appName: '羽瑜影音',
  webDir: probe ? 'dist/probe' : 'dist/app',
};
