// sandbox의 preload는 .mjs 파일이어도 일반 스크립트로 실행된다.
const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame && location.origin === 'http://127.0.0.1:4175') {
  contextBridge.exposeInMainWorld('tabletControlPlatform', 'win32')
  contextBridge.exposeInMainWorld('webkit', {
    messageHandlers: {
      joinInvitation: {
        postMessage: (address) => ipcRenderer.invoke('tabletcontrol:join-invitation', address),
      },
    },
  })
}
