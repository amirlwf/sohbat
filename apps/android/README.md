# SohBat Android 0.1

Capacitor shell around the SohBat web build (`../web/dist`) with a native
microphone foreground service so a voice call keeps running when the user
leaves the app.

- applicationId: `ir.sohbat.app`
- versionName `0.1`, versionCode `1`
- App label: صحبت

## Background voice

The web app controls the native service through the `SohBatCallService`
Capacitor plugin:

```js
await Capacitor.Plugins.SohBatCallService.startCallService(); // on call join
await Capacitor.Plugins.SohBatCallService.stopCallService();  // on call leave
```

`startCallService` requests microphone (and, on Android 13+, notification)
permission, then starts `CallForegroundService` with
`foregroundServiceType="microphone"`, a persistent Persian notification with a
return-to-app action, and a bounded partial wake lock for the call duration.
The WebView allows media autoplay, Capacitor grants microphone capture after
the `RECORD_AUDIO` runtime permission, and the Back button moves the task to
the background instead of destroying the activity while a call is active.

The media itself still lives in the WebView, so this must be verified on a real
device after the web bridge calls the plugin: join a call, press Home, open a
game, and confirm both directions of audio keep working with the screen off
and on. Swiping the task away from Recents can still kill the WebView and the
call; that is an Android platform limit of the WebView approach.

## Error logs

Uncaught exceptions and call-service/plugin errors are written as sanitized
JSON Lines to app-private storage (`files/logs/sohbat-errors.jsonl`, rotated
at 256 KB, one previous file kept). Entries carry timestamp, source, message,
app version, Android version, device model, and a capped stack trace. Tokens,
passwords, secrets, authorization headers, and JWTs are redacted before
writing; never pass credentials or message contents to the logger.

The web layer can read or export recent entries for a future share/save flow:

```js
const { logs, count } = await Capacitor.Plugins.SohBatCallService.getRecentLogs();
const same = await Capacitor.Plugins.SohBatCallService.exportLogs();
```

## Build

```sh
npm install
npx cap sync android   # copies ../web/dist into the Android project
cd android && ./gradlew assembleDebug
```

Requires JDK 21 and Android SDK 36. Debug APK output:
`android/app/build/outputs/apk/debug/app-debug.apk`.
