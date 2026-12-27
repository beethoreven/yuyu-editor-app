const { contextBridge, ipcRenderer, webUtils } = require('electron');
const invoke = async (channel, ...args) => {
  const reply = await ipcRenderer.invoke(channel, ...args);
  if (reply.error) throw new Error(reply.error);
  return reply.value;
};
const listen = (channel) => (listener) => {
  const handler = (_, ...args) => listener(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
};
contextBridge.exposeInMainWorld('yuyuEditor', {
  call: (name, ...args) => invoke('yuyu-editor', name, args),
  onProgress: listen('yuyu-editor:progress'),
  onHidden: listen('yuyu-editor:hidden'),
  // 路徑在這裡從檔案取得，頁面自己造的檔案沒有路徑，也就沒辦法指定要讀哪裡。
  dropped: (...files) => invoke('yuyu-editor:dropped', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
});
