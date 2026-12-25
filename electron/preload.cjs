const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('yuyuEditor', {
  call: async (name, ...args) => {
    const reply = await ipcRenderer.invoke('yuyu-editor', name, args);
    if (reply.error) throw new Error(reply.error);
    return reply.value;
  },
  pathOf: (file) => webUtils.getPathForFile(file),
});
