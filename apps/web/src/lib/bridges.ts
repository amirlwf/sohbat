import { addClientLog } from './clientLog';

interface CallServicePlugin {
  startCallService: () => Promise<unknown>;
  stopCallService: () => Promise<unknown>;
}

interface SohBatWindow extends Window {
  Capacitor?: {
    Plugins?: {
      SohBatCallService?: Partial<CallServicePlugin>;
    };
  };
  sohbatDesktop?: {
    onPushToTalk?: (callback: () => void) => (() => void) | void;
  };
}

let callServiceActive = false;
let callServiceQueue: Promise<void> = Promise.resolve();

function callServicePlugin(): CallServicePlugin | null {
  if (typeof window === 'undefined') return null;
  const plugin = (window as SohBatWindow).Capacitor?.Plugins?.SohBatCallService;
  if (!plugin?.startCallService || !plugin.stopCallService) return null;
  return plugin as CallServicePlugin;
}

export function hasAndroidCallService(): boolean {
  return callServicePlugin() !== null;
}

/**
 * Starts the Android microphone foreground service exactly once per call.
 * On web and desktop this is a no-op. Failures are logged and reported to
 * the caller so the UI can warn without pretending background mode is on.
 */
export function startBackgroundCall(): Promise<boolean> {
  const plugin = callServicePlugin();
  if (!plugin) return Promise.resolve(false);
  callServiceQueue = callServiceQueue.then(async () => {
    if (callServiceActive) return;
    await plugin.startCallService();
    callServiceActive = true;
  });
  return callServiceQueue.then(
    () => true,
    (err: unknown) => {
      callServiceActive = false;
      addClientLog('error', 'android.callService.startFailed', 'سرویس تماس پس‌زمینه اندروید شروع نشد.', {
        context: { error: err instanceof Error ? err : String(err) },
      });
      return false;
    },
  );
}

export function stopBackgroundCall(): Promise<void> {
  const plugin = callServicePlugin();
  if (!plugin) {
    callServiceActive = false;
    return Promise.resolve();
  }
  callServiceQueue = callServiceQueue.then(async () => {
    if (!callServiceActive) return;
    callServiceActive = false;
    await plugin.stopCallService();
  });
  return callServiceQueue.catch((err: unknown) => {
    addClientLog('warn', 'android.callService.stopFailed', 'سرویس تماس پس‌زمینه اندروید متوقف نشد.', {
      context: { error: err instanceof Error ? err : String(err) },
    });
  });
}

/**
 * Desktop sends one signal per global shortcut press, with no payload.
 * The preload bridge also re-dispatches a DOM event, so subscribing to both
 * would double-toggle. Prefer the bridge and use the DOM event only when
 * the bridge is absent.
 */
export function subscribeDesktopPushToTalk(onPress: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const bridge = (window as SohBatWindow).sohbatDesktop;
  if (bridge?.onPushToTalk) {
    const unsubscribe = bridge.onPushToTalk(onPress);
    return typeof unsubscribe === 'function' ? unsubscribe : () => undefined;
  }
  const listener = () => onPress();
  window.addEventListener('sohbat:push-to-talk', listener);
  return () => window.removeEventListener('sohbat:push-to-talk', listener);
}
