import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  getInitialFile: () => ipcRenderer.invoke('get-initial-file'),
  onFileOpened: (callback: (fileData: any) => void) => {
    ipcRenderer.on('file-opened', (_event, value) => callback(value));
  },
});
