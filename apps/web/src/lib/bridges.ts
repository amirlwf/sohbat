import { addClientLog } from './clientLog';
import type { AppIconVariant } from './appIcon';

interface CallServicePlugin {
  startCallService: () => Promise<unknown>;
  stopCallService: () => Promise<unknown>;
  isCallServiceRunning?: () => Promise<{ running?: boolean }>;
  setAppIcon?: (options: { variant: AppIconVariant }) => Promise<unknown>;
  checkPermissions?: () => Promise<{ microphone?: string }>;
  requestPermissions?: (options?: { permissions?: string[] }) => Promise<{ microphone?: string }>;
  openAppSettings?: () => Promise<unknown>;
}

interface SohBatWindow extends Window {
  Capacitor?: {
    Plugins?: {
      SohBatCallService?: Partial<CallServicePlugin>;
    };
  };
  sohbatDesktop?: {
    onPushToTalk?: (callback: () => void) => (() => void) | void;
    setAppIcon?: (variant: AppIconVariant) => Promise<unknown>;
    setCallActive?: (active: boolean) => Promise<unknown>;
    openMicSettings?: () => Promise<boolean>;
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
  if (!plugin) {
    // Desktop: tray keeps the window alive; also block app suspension.
    const desktop = typeof window === 'undefined' ? undefined : (window as SohBatWindow).sohbatDesktop;
    if (desktop?.setCallActive) {
      return desktop.setCallActive(true).then(
        () => true,
        () => false,
      );
    }
    return Promise.resolve(false);
  }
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
    const desktop = typeof window === 'undefined' ? undefined : (window as SohBatWindow).sohbatDesktop;
    return desktop?.setCallActive
      ? desktop.setCallActive(false).then(
          () => undefined,
          () => undefined,
        )
      : Promise.resolve();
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

/**
 * Applies the chosen launcher/tray icon on native shells.
 * Android swaps the enabled activity-alias; desktop swaps tray/window icon.
 * Plain web has no native icon, so this resolves false there.
 */
export async function setNativeAppIcon(variant: AppIconVariant): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const win = window as SohBatWindow;
  try {
    if (win.sohbatDesktop?.setAppIcon) {
      await win.sohbatDesktop.setAppIcon(variant);
      return true;
    }
    const plugin = win.Capacitor?.Plugins?.SohBatCallService;
    if (plugin?.setAppIcon) {
      await plugin.setAppIcon({ variant });
      return true;
    }
  } catch (err) {
    addClientLog('warn', 'appIcon.setFailed', 'تغییر آیکون برنامه انجام نشد.', {
      context: { variant, error: err instanceof Error ? err : String(err) },
    });
  }
  return false;
}

export async function isBackgroundCallRunning(): Promise<boolean | null> {
  const plugin = callServicePlugin();
  if (!plugin?.isCallServiceRunning) return null;
  try {
    const result = await plugin.isCallServiceRunning();
    return Boolean(result?.running);
  } catch {
    return null;
  }
}

function nativeMicState(value: string | undefined): 'granted' | 'denied' | 'prompt' | null {
  if (value === 'granted') return 'granted';
  if (value === 'denied') return 'denied';
  if (value === 'prompt' || value === 'prompt-with-rationale') return 'prompt';
  return null;
}

export async function checkNativeMicPermission(): Promise<'granted' | 'denied' | 'prompt' | null> {
  const plugin = callServicePlugin();
  if (!plugin?.checkPermissions) return null;
  try {
    return nativeMicState((await plugin.checkPermissions())?.microphone);
  } catch {
    return null;
  }
}

export async function requestNativeMicPermission(): Promise<'granted' | 'denied' | 'prompt' | null> {
  const plugin = callServicePlugin();
  if (!plugin?.requestPermissions) return null;
  try {
    return nativeMicState(
      (await plugin.requestPermissions({ permissions: ['microphone'] }))?.microphone,
    );
  } catch {
    return null;
  }
}

/** Opens OS app/microphone settings where the platform allows it. */
export async function openMicSettings(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const win = window as SohBatWindow;
  try {
    if (win.sohbatDesktop?.openMicSettings) return Boolean(await win.sohbatDesktop.openMicSettings());
    const plugin = win.Capacitor?.Plugins?.SohBatCallService;
    if (plugin?.openAppSettings) {
      await plugin.openAppSettings();
      return true;
    }
  } catch (err) {
    addClientLog('warn', 'mic.openSettingsFailed', 'باز کردن تنظیمات میکروفون انجام نشد.', {
      context: { error: err instanceof Error ? err : String(err) },
    });
  }
  return false;
}

export function hasNativeMicSettings(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as SohBatWindow;
  return Boolean(win.sohbatDesktop?.openMicSettings || win.Capacitor?.Plugins?.SohBatCallService?.openAppSettings);
}
