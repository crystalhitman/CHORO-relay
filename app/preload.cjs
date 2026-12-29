// The only bridge between the window and the relay.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('relay', {
  call: (action, ...args) => ipcRenderer.invoke('relay', action, args),
  on: f => { ipcRenderer.on('relay', (e, x) => f(x.kind, x.data)); },
});
