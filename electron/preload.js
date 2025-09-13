// Electron preload: expose a minimal, safe IPC bridge to the renderer (CommonJS)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  invoke: (channel, args) => ipcRenderer.invoke(channel, args),
  on: (event, listener) => {
    const wrapped = (_evt, ...rest) => listener(...rest)
    ipcRenderer.on(event, wrapped)
    return () => ipcRenderer.removeListener(event, wrapped)
  },
  off: (event, listener) => ipcRenderer.removeListener(event, listener),
});
