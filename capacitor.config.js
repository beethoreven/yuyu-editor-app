// YUYU_EDITOR_TARGET=probe 時包的是相容性檢查頁，不是正式的 App。
const probe = process.env.YUYU_EDITOR_TARGET === 'probe';

export default {
  appId: 'com.beethoreven.yuyueditor',
  appName: 'yuyu-editor',
  webDir: probe ? 'dist/probe' : 'dist/app',
};
