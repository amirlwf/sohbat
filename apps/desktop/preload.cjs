'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const PTT_EVENT = 'sohbat:push-to-talk';

// Minimal, safe bridge. The web client can optionally use this to react to
// the global push-to-talk shortcut (Control+Shift+Space) even while the
// window is hidden in the tray:
//   window.sohbatDesktop?.onPushToTalk(() => { ...toggle mic... });
// The same signal is re-dispatched as a DOM CustomEvent named
// "sohbat:push-to-talk" on window.
contextBridge.exposeInMainWorld('sohbatDesktop', {
  platform: process.platform,
  version: '0.1',
  setAppIcon(variant) {
    return ipcRenderer.invoke('sohbat:set-app-icon', variant === 'dark' ? 'dark' : 'light');
  },
  setCallActive(active) {
    return ipcRenderer.invoke('sohbat:set-call-active', Boolean(active));
  },
  openMicSettings() {
    return ipcRenderer.invoke('sohbat:open-mic-settings');
  },
  onPushToTalk(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = () => {
      callback();
      window.dispatchEvent(new CustomEvent(PTT_EVENT));
    };
    ipcRenderer.on(PTT_EVENT, listener);
    return () => ipcRenderer.removeListener(PTT_EVENT, listener);
  },
});
