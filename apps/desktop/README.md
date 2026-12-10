# SohBat Desktop 0.1

Electron shell around the SohBat web client (`../web`). Package version is
`0.1.0`; the displayed app version is **0.1**.

## Run locally

```bash
npm install
npm start        # builds ../web first, then launches Electron
```

The bundled web build is served by the main process from `127.0.0.1` on an
ephemeral port. That keeps the API's localhost CORS rule satisfied and gives
the renderer a secure context for microphone access. The API itself is not
bundled; the web client still talks to its configured API URL
(default `http://localhost:8787`).

## Background voice behavior

- Closing the window or minimizing it **hides SohBat to the system tray**.
  The renderer is not destroyed and `backgroundThrottling` is disabled, so
  the LiveKit voice connection and audio keep running while hidden.
- The tray menu (Persian) has: نمایش صحبت (show), باز کردن پوشه لاگ‌ها
  (open logs folder), and خروج (quit). Only Quit actually exits.
- Single-instance lock: launching SohBat again focuses the existing window.
- Global push-to-talk shortcut: `Control+Shift+Space`. It sends the IPC
  event `sohbat:push-to-talk` to the renderer. The web client can subscribe
  via `window.sohbatDesktop.onPushToTalk(callback)` (exposed by
  `preload.cjs`); the same signal is re-dispatched as a DOM `CustomEvent`
  named `sohbat:push-to-talk`. If the shortcut cannot be registered (for
  example another app owns it), the app keeps running and logs a warning.

## Logging

Structured JSON Lines logs are written locally to
`<userData>/logs/sohbat.log` (for example
`%APPDATA%/SohBat/logs/sohbat.log` on Windows,
`~/.config/SohBat/logs/sohbat.log` on Linux).

- Each file is capped at 1 MB and rotated (`sohbat.log.1` … `.3`).
- Captured: app start, static server, tray/shortcut failures, main-process
  `uncaughtException`/`unhandledRejection`, renderer crash
  (`render-process-gone`), window unresponsive/responsive, child process
  exits.
- Tokens, passwords, secrets, authorization headers, and Bearer tokens are
  redacted before anything is written. Logs never leave the device.
- Tray menu item «باز کردن پوشه لاگ‌ها» opens the logs folder.

## Icon

`build/icon.png` and `assets/icon.png` are copies of the chosen brand app
icon `../../assets/brand/sohbat-app-icon.png` (orange symbol). Refresh with
`npm run icon`. electron-builder derives the Windows `.ico` from the PNG.

## Build packages

```bash
npm run dist:linux   # Linux AppImage -> release/SohBat-0.1.AppImage
npm run dist:win     # Windows NSIS installer + portable exe
npm run pack         # unpacked app directory (no installer)
```

Each dist script rebuilds `../web` first and bundles `../web/dist` as an
extra resource (`web-dist`). Building Windows targets on Linux requires
Wine; without it, build `dist:win` on a Windows machine or CI runner.
