const { contextBridge, ipcRenderer } = require('electron');
const jobs = ipcRenderer.sendSync('probe:jobs');
contextBridge.exposeInMainWorld('probeHost', {
  jobs,
  read: (index, start, end) => ipcRenderer.invoke('probe:read', index, start, end),
  save: (name, data) => ipcRenderer.invoke('probe:save', name, data),
  alive: () => ipcRenderer.send('probe:alive'),
  done: (report) => ipcRenderer.send('probe:done', report),
});
