const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('yuyuEditor', {
  call: async (name, ...args) => {
    const reply = await ipcRenderer.invoke('yuyu-editor', name, args);
    if (reply.error) throw new Error(reply.error);
    return reply.value;
  },
  onProgress: (listener) => {
    const handler = (_, name, ratio) => listener(name, ratio);
    ipcRenderer.on('yuyu-editor:progress', handler);
    return () => ipcRenderer.off('yuyu-editor:progress', handler);
  },
  pathOf: (file) => webUtils.getPathForFile(file),
});
