import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type {
  ConnectionQuality,
  LocalAudioTrack,
  Participant,
  RemoteTrack,
  Room,
  Track,
  TrackPublishOptions,
} from 'livekit-client';
import { ApiError, api, getApiUrl, setApiUrl, tokenStore, wsUrl } from './api';
import iconDark from './assets/sohbat-icon-dark.png';
import iconLight from './assets/sohbat-icon-light.png';
import { applyFavicon, getStoredAppIcon, storeAppIcon } from './lib/appIcon';
import type { AppIconVariant } from './lib/appIcon';
import {
  checkNativeMicPermission,
  hasAndroidCallService,
  hasNativeMicSettings,
  isBackgroundCallRunning,
  openMicSettings,
  requestNativeMicPermission,
  setNativeAppIcon,
  startBackgroundCall,
  stopBackgroundCall,
  subscribeDesktopPushToTalk,
} from './lib/bridges';
import { queryMicPermission, requestMicPermission, watchMicPermission } from './lib/micPermission';
import type { MicPermissionState } from './lib/micPermission';
import { addClientLog, clearClientLogs, clientLogsJson, installClientLogHandlers, readClientLogs } from './lib/clientLog';
import type { ClientLogEntry } from './lib/clientLog';
import { initials, parseInviteCode } from './lib/invite';
import { canManageServer } from './lib/permissions';
import { AccountSettings, Avatar, ChatPanel, ConfirmDialog, ManagementModal, MicSettingsUi } from './components';
import { DEFAULT_MIC_SETTINGS, effectivePermissions, formatCallDuration, micCaptureOptions, micPublishDtx } from './lib/features';
import type { MicSettings } from './lib/features';
import { EMPTY_VOICE_STATS, extractVoiceStats, isMicEnabled } from './lib/voiceStats';
import type { ByteSample, VoiceMode, VoiceStats } from './lib/voiceStats';
import type { AdminErrorSummary, AdminOverview, Channel, Community, Invite, PresenceUser, User } from './types';

const APP_VERSION = '0.1';

type View = 'app' | 'admin';
type MobileTab = 'channels' | 'stage' | 'members';
type ModalKind = 'community' | 'channel' | 'join' | 'invite' | 'settings' | 'manage' | null;
type VoiceConnection = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'not_configured' | 'error';

interface VoiceParticipantView {
  identity: string;
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  micMuted: boolean;
  quality: ConnectionQuality;
}

// Mono Opus with a high ceiling for speech. DTX saves bandwidth in silence
// and RED adds redundancy so single lost packets do not chop words. The
// preset values match AudioPresets.musicHighQuality in the SDK, which is
// loaded lazily on join so the first page load stays light.
const MIC_PUBLISH: TrackPublishOptions = {
  source: 'microphone' as Track.Source,
  audioPreset: { maxBitrate: 96000, priority: 'high' },
  dtx: true,
  red: true,
  forceStereo: false,
  stopMicTrackOnMute: false,
};

function qualityLabel(quality: ConnectionQuality): string {
  if (quality === 'excellent') return 'کیفیت اتصال عالی';
  if (quality === 'good') return 'کیفیت اتصال خوب';
  if (quality === 'poor') return 'کیفیت اتصال ضعیف';
  if (quality === 'lost') return 'اتصال از دست رفته';
  return 'کیفیت اتصال نامشخص';
}

function formatStat(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return value.toLocaleString('fa-IR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const PULSE_BARS = [10, 22, 14, 30, 18, 26, 12];

function Pulse({ level = 0, speaking = false }: { level?: number; speaking?: boolean }) {
  return (
    <span className={`pulse${speaking ? ' is-speaking' : ''}`} aria-hidden="true">
      {PULSE_BARS.map((height, index) => (
        <span
          key={index}
          style={{ height: `${Math.max(5, height * (speaking ? 0.55 + level : 0.55))}px` }}
        />
      ))}
    </span>
  );
}

const APP_ICON_EVENT = 'sohbat:app-icon';
const APP_ICON_SRC: Record<AppIconVariant, string> = { light: iconLight, dark: iconDark };

function useAppIcon(): [AppIconVariant, (variant: AppIconVariant) => void] {
  const [variant, setVariant] = useState<AppIconVariant>(() => getStoredAppIcon());
  useEffect(() => {
    const listener = (event: Event) => setVariant((event as CustomEvent<AppIconVariant>).detail);
    window.addEventListener(APP_ICON_EVENT, listener);
    return () => window.removeEventListener(APP_ICON_EVENT, listener);
  }, []);
  const choose = useCallback((next: AppIconVariant) => {
    storeAppIcon(next);
    applyFavicon(APP_ICON_SRC[next]);
    void setNativeAppIcon(next);
    window.dispatchEvent(new CustomEvent<AppIconVariant>(APP_ICON_EVENT, { detail: next }));
  }, []);
  return [variant, choose];
}

function Brand({ large = false }: { large?: boolean }) {
  const [iconVariant] = useAppIcon();
  return (
    <span className={`brand-mark${large ? ' is-large' : ''}`}>
      <img src={APP_ICON_SRC[iconVariant]} alt="" aria-hidden="true" width={512} height={512} />
      <span className="brand-name">
        صحبت
        <small dir="ltr">SohBat {APP_VERSION}</small>
      </span>
    </span>
  );
}

function AdminBadge() {
  return <span className="admin-badge">ادمین</span>;
}

function AppIconChoice() {
  const [variant, choose] = useAppIcon();
  const options: { value: AppIconVariant; label: string }[] = [
    { value: 'light', label: 'روشن' },
    { value: 'dark', label: 'تیره' },
  ];
  return (
    <div>
      <strong>آیکون برنامه</strong>
      <p className="modal-text">آیکونی که بیرون اپ، روی صفحه اصلی گوشی یا سینی سیستم می‌بینی.</p>
      <div className="icon-choice" role="group" aria-label="انتخاب آیکون برنامه">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={variant === option.value ? 'is-active' : ''}
            onClick={() => choose(option.value)}
            aria-pressed={variant === option.value}
          >
            <img src={APP_ICON_SRC[option.value]} alt="" aria-hidden="true" width={512} height={512} />
            <span>{option.label}</span>
            {variant === option.value && <small>انتخاب شده</small>}
          </button>
        ))}
      </div>
    </div>
  );
}

function ServerAddressField({
  onChanged,
  compact = false,
}: {
  onChanged: (nextUrl: string) => void;
  compact?: boolean;
}) {
  const [value, setValue] = useState(() => getApiUrl());
  const [saved, setSaved] = useState('');
  const [fieldError, setFieldError] = useState('');
  const current = getApiUrl();
  const dirty = value.trim() !== current;
  function save() {
    setSaved('');
    setFieldError('');
    try {
      const next = setApiUrl(value);
      setValue(next);
      if (next !== current) {
        addClientLog('info', 'server.changed', 'آدرس سرور صحبت تغییر کرد.', {
          context: { server: next },
        });
        onChanged(next);
      } else {
        setSaved('همین سرور فعلی است.');
      }
    } catch (err) {
      setFieldError(err instanceof Error ? err.message : 'آدرس سرور درست نیست.');
    }
  }
  return (
    <div className={`server-field${compact ? ' is-compact' : ''}`}>
      <label className="field">
        <span>آدرس سرور صحبت</span>
        <input
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setSaved('');
            setFieldError('');
          }}
          placeholder="http://localhost:8787"
          dir="ltr"
          inputMode="url"
          autoComplete="url"
          spellCheck={false}
        />
      </label>
      <p className="server-note">
        اگر سرور عوض شود، برای امنیت از حساب فعلی خارج می‌شوی و باید دوباره وارد شوی.
      </p>
      {fieldError && (
        <p className="field-error" role="alert">
          {fieldError}
        </p>
      )}
      {saved && (
        <p className="server-saved" role="status">
          {saved}
        </p>
      )}
      <button type="button" className="btn btn-soft" onClick={save} disabled={!dirty}>
        ذخیره آدرس سرور
      </button>
    </div>
  );
}

function LocalLogActions({ onCleared }: { onCleared?: () => void }) {
  const [message, setMessage] = useState('');
  function download() {
    const blob = new Blob([clientLogsJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sohbat-client-logs.json';
    link.click();
    URL.revokeObjectURL(url);
    setMessage('فایل لاگ ساخته شد.');
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(clientLogsJson());
      setMessage('لاگ‌ها کپی شدند.');
    } catch {
      setMessage('کپی خودکار انجام نشد. از دانلود فایل استفاده کن.');
    }
  }
  return (
    <div className="log-actions">
      <div className="row-actions">
        <button type="button" className="btn btn-soft" onClick={download}>
          دانلود لاگ این دستگاه
        </button>
        <button type="button" className="btn btn-soft" onClick={() => void copy()}>
          کپی لاگ
        </button>
        <button
          type="button"
          className="btn btn-soft"
          onClick={() => {
            clearClientLogs();
            setMessage('لاگ این دستگاه پاک شد.');
            onCleared?.();
          }}
        >
          پاک کردن لاگ
        </button>
      </div>
      {message && (
        <p className="server-saved" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    mic: (
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>
    ),
    micOff: (
      <>
        <path d="M4 4l16 16M9 6a3 3 0 0 1 6 0v5M15 11a3 3 0 0 1-5.2 2M5 11a7 7 0 0 0 11.5 5.3M12 18v3" />
      </>
    ),
    headphones: <path d="M4 15v-2a8 8 0 0 1 16 0v2M4 15h3v5H4zM17 15h3v5h-3z" />,
    plus: <path d="M12 5v14M5 12h14" />,
    copy: (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15V6a2 2 0 0 1 2-2h9" />
      </>
    ),
    logout: <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M16 17l5-5-5-5M21 12H9" />,
    shield: <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />,
    hash: <path d="M9 4L7 20M17 4l-2 16M4 9h17M3 15h17" />,
    volume: <path d="M4 10v4h4l5 4V6l-5 4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />,
    users: (
      <>
        <circle cx="9" cy="8" r="3.5" />
        <path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5a3.5 3.5 0 0 1 0 6.6M18.5 14.9c1.6.8 2.5 2.4 2.5 5.1" />
      </>
    ),
    ticket: <path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2.5 2.5 0 0 0 0 5v1a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1a2.5 2.5 0 0 0 0-5zM13 6v2M13 11v2M13 16v2" />,
    x: <path d="M6 6l12 12M18 6L6 18" />,
    check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    gear: (
      <>
        <circle cx="12" cy="12" r="3.2" />
        <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
      </>
    ),
  };
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="بستن">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function normalizePresence(raw: unknown): PresenceUser | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const candidate = (obj.user && typeof obj.user === 'object' ? obj.user : obj) as Record<string, unknown>;
  const id = candidate.id ?? candidate.userId;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  const username = typeof candidate.username === 'string' ? candidate.username : '';
  const displayName = typeof candidate.displayName === 'string' ? candidate.displayName : username || 'کاربر';
  return {
    id: String(id),
    username,
    displayName,
    role: candidate.role === 'admin' ? 'admin' : 'user',
    hasAvatar: candidate.hasAvatar === true,
    avatarVersion: typeof candidate.avatarVersion === 'number' ? candidate.avatarVersion : 0,
  };
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<View>('app');
  const [mobileTab, setMobileTab] = useState<MobileTab>('stage');
  const [modal, setModal] = useState<ModalKind>(null);
  const [communities, setCommunities] = useState<Community[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [communityId, setCommunityId] = useState<string | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const [wsStatus, setWsStatus] = useState<'connecting' | 'online' | 'offline'>('offline');
  const [loadingCommunities, setLoadingCommunities] = useState(false);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [authNotice, setAuthNotice] = useState('');
  const [invite, setInvite] = useState<Invite | null>(null);
  const [copied, setCopied] = useState(false);
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [mode, setMode] = useState<VoiceMode>('vad');
  const [pttHeld, setPttHeld] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [micError, setMicError] = useState('');
  const [level, setLevel] = useState(0);
  const [voiceConnection, setVoiceConnection] = useState<VoiceConnection>('disconnected');
  const [voiceError, setVoiceError] = useState('');
  const [voiceParticipants, setVoiceParticipants] = useState<VoiceParticipantView[]>([]);
  const [voiceStats, setVoiceStats] = useState<VoiceStats>(EMPTY_VOICE_STATS);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('unknown');
  const [micPromptOpen, setMicPromptOpen] = useState(false);
  const [micPromptDismissed, setMicPromptDismissed] = useState(false);
  const [backgroundWarning, setBackgroundWarning] = useState('');
  const [micSettings, setMicSettings] = useState<MicSettings>(() => {
    try {
      const raw = localStorage.getItem('sohbat.micSettings');
      return raw ? { ...DEFAULT_MIC_SETTINGS, ...JSON.parse(raw) } : DEFAULT_MIC_SETTINGS;
    } catch { return DEFAULT_MIC_SETTINGS; }
  });
  const [canSpeak, setCanSpeak] = useState(true);
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [callElapsed, setCallElapsed] = useState(0);
  const [renameChannelTarget, setRenameChannelTarget] = useState<Channel | null>(null);
  const [deleteChannelTarget, setDeleteChannelTarget] = useState<Channel | null>(null);
  const canSpeakRef = useRef(true);
  const micSettingsRef = useRef(micSettings);
  micSettingsRef.current = micSettings;
  const changeMicSettings = useCallback((next: MicSettings) => {
    setMicSettings(next);
    try { localStorage.setItem('sohbat.micSettings', JSON.stringify(next)); } catch { /* private mode */ }
  }, []);

  const communityRef = useRef<string | null>(null);
  communityRef.current = communityId;
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const roomRef = useRef<Room | null>(null);
  const voiceChannelRef = useRef<string | null>(null);
  const voiceGenerationRef = useRef(0);
  const remoteAudioRef = useRef(new Map<string, { track: RemoteTrack; element: HTMLAudioElement; identity: string }>());
  const micQueueRef = useRef<Promise<void>>(Promise.resolve());
  const statsSampleRef = useRef<ByteSample | null>(null);
  const controlsRef = useRef({ muted, deafened, mode, pttHeld });
  controlsRef.current = { muted, deafened, mode, pttHeld };
  const voiceStateRef = useRef({ inVoice: false, voiceConnection });
  voiceStateRef.current = {
    inVoice: voiceConnection === 'connected' || voiceConnection === 'reconnecting',
    voiceConnection,
  };
  const memberNamesRef = useRef(new Map<string, string>());
  const disconnectVoiceRef = useRef<() => Promise<void>>(async () => undefined);
  const loadCommunitiesRef = useRef<() => Promise<void>>(async () => undefined);

  const community = communities.find((item) => item.id === communityId) ?? null;
  const channel = channels.find((item) => item.id === channelId) ?? null;
  const isVoice = channel?.type === 'voice';
  const isAdmin = canManageServer(user);
  const permissions = effectivePermissions(user, community?.myPermissions);
  const voiceChannelName = channels.find((item) => item.id === voiceChannelRef.current)?.name;

  const members = useMemo(() => {
    if (!user) return presence;
    if (presence.some((item) => item.id === user.id)) {
      return presence.map((item) => (item.id === user.id ? { ...item, role: user.role } : item));
    }
    return [
      { id: user.id, username: user.username, displayName: user.displayName, role: user.role, hasAvatar: user.hasAvatar, avatarVersion: user.avatarVersion },
      ...presence,
    ];
  }, [presence, user]);

  memberNamesRef.current = new Map(members.map((member) => [member.id, member.displayName]));
  const inVoice = voiceConnection === 'connected' || voiceConnection === 'reconnecting';
  const localVoiceParticipant = voiceParticipants.find((item) => item.isLocal) ?? null;
  const speaking = inVoice
    ? Boolean(localVoiceParticipant?.isSpeaking)
    : micOn && !muted && level > 0.08 && (mode === 'vad' || pttHeld);

  useEffect(() => {
    if (voiceConnection === 'connected' && connectedAt === null) setConnectedAt(Date.now());
    if (voiceConnection === 'disconnected' || voiceConnection === 'error' || voiceConnection === 'not_configured') {
      setConnectedAt(null);
      setCallElapsed(0);
    }
  }, [voiceConnection, connectedAt]);
  useEffect(() => {
    if (!connectedAt) return;
    const tick = () => setCallElapsed(Date.now() - connectedAt);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [connectedAt]);

  const loadCommunities = useCallback(async (selectId?: string) => {
    setLoadingCommunities(true);
    setError('');
    try {
      const data = await api.communities();
      setCommunities(data.communities);
      setCommunityId((current) => {
        if (selectId) return selectId;
        if (current && data.communities.some((item) => item.id === current)) return current;
        return data.communities[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'بارگذاری جمع‌ها انجام نشد.');
    } finally {
      setLoadingCommunities(false);
    }
  }, []);

  useEffect(() => {
    installClientLogHandlers();
    const variant = getStoredAppIcon();
    applyFavicon(APP_ICON_SRC[variant]);
    void setNativeAppIcon(variant);
  }, []);

  const refreshMicPermission = useCallback(async (): Promise<MicPermissionState> => {
    const native = await checkNativeMicPermission();
    const state = native ?? (await queryMicPermission());
    setMicPermission(state);
    if (state === 'granted') setMicPromptOpen(false);
    return state;
  }, []);

  const askMicPermission = useCallback(async (): Promise<MicPermissionState> => {
    const native = await requestNativeMicPermission();
    const state = native === 'granted' ? 'granted' : await requestMicPermission();
    setMicPermission(state);
    if (state === 'granted') {
      setMicPromptOpen(false);
      setMicError('');
    }
    return state;
  }, []);

  // On entering the app, explain the microphone need first, then let the
  // user trigger the real OS/browser permission request from that message.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void refreshMicPermission().then((state) => {
      if (!cancelled && state !== 'granted' && state !== 'unsupported') setMicPromptOpen(true);
    });
    let unwatch: (() => void) | undefined;
    void watchMicPermission((state) => {
      setMicPermission(state);
      if (state === 'granted') setMicPromptOpen(false);
    }).then((fn) => {
      unwatch = fn;
    });
    const recheck = () => {
      if (document.visibilityState === 'visible') void refreshMicPermission();
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      cancelled = true;
      unwatch?.();
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [user, refreshMicPermission]);

  // Leaving the app must not drop the call: re-assert the Android
  // foreground service / desktop suspension blocker when hidden, and
  // verify it on return so failures are visible instead of silent.
  useEffect(() => {
    if (!inVoice) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void startBackgroundCall().then((ok) => {
          if (hasAndroidCallService() && !ok) {
            setBackgroundWarning('سرویس پس‌زمینه اندروید فعال نیست؛ تماس ممکن است با خروج از اپ قطع شود.');
          }
        });
      } else {
        void isBackgroundCallRunning().then((running) => {
          if (running === false) {
            setBackgroundWarning('سرویس پس‌زمینه اندروید فعال نیست؛ تماس ممکن است با خروج از اپ قطع شود.');
          } else if (running === true) {
            setBackgroundWarning('');
          }
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [inVoice]);

  useEffect(() => {
    // Desktop global shortcut sends one press signal with no payload.
    // In auto mode it toggles mute. In push-to-talk mode it toggles the
    // held state, which is the only sensible mapping for a press-only signal.
    return subscribeDesktopPushToTalk(() => {
      if (!voiceStateRef.current.inVoice) return;
      const controls = controlsRef.current;
      if (controls.mode === 'ptt') {
        if (controls.deafened) return;
        if (!controls.pttHeld && controls.muted) setMuted(false);
        setPttHeld(!controls.pttHeld);
      } else {
        setPttHeld(false);
        setMuted(!controls.muted);
      }
    });
  }, []);

  useEffect(() => {
    const token = tokenStore.get();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then((data) => setUser(data.user))
      .catch(() => tokenStore.clear())
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    if (user) void loadCommunities();
  }, [user, loadCommunities]);

  useEffect(() => {
    if (!communityId) {
      setChannels([]);
      setChannelId(null);
      return;
    }
    let cancelled = false;
    setLoadingChannels(true);
    api
      .channels(communityId)
      .then((data) => {
        if (cancelled) return;
        const sorted = [...data.channels].sort((a, b) => a.position - b.position);
        setChannels(sorted);
        setChannelId((current) =>
          current && sorted.some((item) => item.id === current)
            ? current
            : (sorted.find((item) => item.type === 'voice') ?? sorted[0])?.id ?? null,
        );
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : 'بارگذاری کانال‌ها انجام نشد.'))
      .finally(() => !cancelled && setLoadingChannels(false));
    return () => {
      cancelled = true;
    };
  }, [communityId]);

  useEffect(() => {
    if (!user) return;
    const token = tokenStore.get();
    if (!token) return;
    let socket: WebSocket | null = null;
    let reconnectTimer = 0;
    let pingTimer = 0;
    let closed = false;

    const connect = () => {
      setWsStatus('connecting');
      socket = new WebSocket(wsUrl(token));
      socket.onopen = () => {
        setWsStatus('online');
        pingTimer = window.setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'ping' })), 25000);
      };
      socket.onmessage = (event) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const payload = (data.payload && typeof data.payload === 'object' ? data.payload : data) as Record<string, unknown>;
        window.dispatchEvent(new CustomEvent('sohbat:ws', { detail: data }));
        if (data.type === 'presence.snapshot') {
          const list = (payload.users ?? payload.presence ?? data.users) as unknown;
          if (Array.isArray(list)) {
            setPresence(list.map(normalizePresence).filter((item): item is PresenceUser => item !== null));
          }
        } else if (data.type === 'presence.joined') {
          const joined = normalizePresence(payload);
          if (joined) setPresence((current) => (current.some((item) => item.id === joined.id) ? current : [...current, joined]));
        } else if (data.type === 'presence.left') {
          const left = normalizePresence(payload);
          const leftId = left?.id ?? (typeof payload.userId === 'string' ? payload.userId : null);
          if (leftId) setPresence((current) => current.filter((item) => item.id !== leftId));
        } else if (data.type === 'channel.created') {
          const created = (payload.channel ?? payload) as Channel;
          if (created?.id && created.communityId === communityRef.current) {
            setChannels((current) => (current.some((item) => item.id === created.id) ? current : [...current, created]));
          }
        } else if (data.type === 'community.created') {
          const created = (payload.community ?? payload) as Community;
          if (created?.id) {
            setCommunities((current) => (current.some((item) => item.id === created.id) ? current : [...current, created]));
          }
        } else if (data.type === 'presence.updated') {
          const updated = normalizePresence(payload);
          if (updated) {
            setPresence((current) => current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
          }
        } else if (data.type === 'channel.updated') {
          const updated = (payload.channel ?? payload) as Channel;
          if (updated?.id) setChannels((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        } else if (data.type === 'channel.deleted') {
          const id = (payload.channelId ?? payload.id) as string | undefined;
          if (id) {
            setChannels((current) => current.filter((item) => item.id !== id));
            if (voiceChannelRef.current === id) void disconnectVoiceRef.current();
          }
        } else if (data.type === 'community.updated') {
          const updated = (payload.community ?? payload) as Community;
          if (updated?.id) setCommunities((current) => current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
        } else if (data.type === 'community.deleted') {
          const id = (payload.communityId ?? payload.id) as string | undefined;
          if (id) {
            setCommunities((current) => current.filter((item) => item.id !== id));
            if (communityRef.current === id) { setCommunityId(null); void disconnectVoiceRef.current(); }
          }
        } else if (data.type === 'member.removed' || data.type === 'member.permissions_changed') {
          void loadCommunitiesRef.current();
        }
      };
      socket.onclose = () => {
        window.clearInterval(pingTimer);
        if (!closed) {
          setWsStatus('offline');
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(reconnectTimer);
      window.clearInterval(pingTimer);
      socket?.close();
    };
  }, [user]);

  const stopMic = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    setMicOn(false);
    setLevel(0);
  }, []);

  useEffect(() => stopMic, [stopMic]);

  const snapshotParticipants = useCallback((room: Room, speakers?: Participant[]) => {
    if (roomRef.current !== room) return;
    const speakingIds = new Set((speakers ?? room.activeSpeakers).map((item) => item.identity));
    const all: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
    setVoiceParticipants(
      all.map((participant) => {
        const publication = participant.getTrackPublication('microphone' as Track.Source);
        const isLocal = participant.identity === room.localParticipant.identity;
        return {
          identity: participant.identity,
          name: participant.name?.trim() || memberNamesRef.current.get(participant.identity) || participant.identity,
          isLocal,
          isSpeaking: speakingIds.has(participant.identity) || participant.isSpeaking,
          micMuted: isLocal
            ? !isMicEnabled(controlsRef.current) || Boolean(publication?.isMuted)
            : !publication || publication.isMuted,
          quality: participant.connectionQuality,
        };
      }),
    );
  }, []);

  const cleanupRemoteAudio = useCallback(() => {
    for (const { track, element } of remoteAudioRef.current.values()) {
      track.detach(element);
      element.pause();
      element.srcObject = null;
      element.remove();
    }
    remoteAudioRef.current.clear();
  }, []);

  const disconnectVoice = useCallback(
    async (nextState: VoiceConnection = 'disconnected') => {
      voiceGenerationRef.current += 1;
      const room = roomRef.current;
      roomRef.current = null;
      voiceChannelRef.current = null;
      cleanupRemoteAudio();
      setVoiceParticipants([]);
      setVoiceStats(EMPTY_VOICE_STATS);
      statsSampleRef.current = null;
      setAudioBlocked(false);
      setPttHeld(false);
      setVoiceConnection(nextState);
      void stopBackgroundCall();
      if (room) await room.disconnect(true).catch(() => undefined);
    },
    [cleanupRemoteAudio],
  );

  disconnectVoiceRef.current = () => disconnectVoice();
  loadCommunitiesRef.current = () => loadCommunities();
  useEffect(() => () => void disconnectVoice(), [disconnectVoice]);

  // Switching to a text channel keeps the voice call running; only an
  // explicit leave, community switch or channel deletion ends it.

  const applyMicState = useCallback(() => {
    micQueueRef.current = micQueueRef.current
      .then(async () => {
        const room = roomRef.current;
        if (!room) return;
        const desired = isMicEnabled(controlsRef.current);
        await room.localParticipant.setMicrophoneEnabled(
          desired && canSpeakRef.current,
          micCaptureOptions(micSettingsRef.current),
          { ...MIC_PUBLISH, dtx: micPublishDtx(micSettingsRef.current) },
        );
        snapshotParticipants(room);
      })
      .catch((err: unknown) => {
        if (roomRef.current) {
          setVoiceError('تغییر وضعیت میکروفون انجام نشد. اجازه میکروفون مرورگر را بررسی کن.');
          addClientLog('error', 'voice.microphoneToggleFailed', 'تغییر وضعیت میکروفون انجام نشد.', {
            context: { error: err instanceof Error ? err : String(err) },
          });
        }
      });
    return micQueueRef.current;
  }, [snapshotParticipants]);

  useEffect(() => {
    for (const { element } of remoteAudioRef.current.values()) {
      element.muted = deafened;
      if (!deafened) void element.play().catch(() => setAudioBlocked(true));
    }
    if (inVoice) void applyMicState();
  }, [muted, deafened, mode, pttHeld, inVoice, applyMicState]);

  useEffect(() => {
    if (!inVoice) return;
    let cancelled = false;
    const poll = async () => {
      const room = roomRef.current;
      if (!room) return;
      const tracks: Array<{ getRTCStatsReport: () => Promise<RTCStatsReport | undefined> }> = [];
      const localTrack = room.localParticipant.getTrackPublication('microphone' as Track.Source)?.track;
      if (localTrack) tracks.push(localTrack);
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.audioTrackPublications.values()) {
          if (publication.track) tracks.push(publication.track);
        }
      }
      const reports = await Promise.all(
        tracks.map(async (track) => {
          try {
            const report = await track.getRTCStatsReport();
            return report ? ([...report.values()] as unknown as Record<string, unknown>[]) : [];
          } catch {
            return [];
          }
        }),
      );
      if (cancelled || roomRef.current !== room) return;
      const { stats, sample } = extractVoiceStats(reports, statsSampleRef.current);
      statsSampleRef.current = sample;
      setVoiceStats(stats);
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [inVoice]);

  async function connectVoice() {
    if (!channel || !isVoice) return;
    if (!permissions.joinVoice) {
      setVoiceConnection('error');
      setVoiceError('مجوز ورود به کانال صوتی در این جمع را نداری.');
      return;
    }
    if (micPermission !== 'granted') {
      const state = await askMicPermission();
      if (state !== 'granted') {
        setVoiceConnection('error');
        setVoiceError(
          state === 'unsupported'
            ? 'میکروفونی پیدا نشد یا مرورگر دسترسی به آن را پشتیبانی نمی‌کند.'
            : 'اجازه میکروفون داده نشده است. برای تماس صوتی باید اجازه میکروفون را فعال کنی.',
        );
        setMicPromptDismissed(false);
        setMicPromptOpen(true);
        return;
      }
    }
    if (roomRef.current && voiceChannelRef.current === channel.id) return;
    if (roomRef.current) await disconnectVoice();
    const generation = ++voiceGenerationRef.current;
    const targetChannelId = channel.id;
    const isStale = () => generation !== voiceGenerationRef.current;
    voiceChannelRef.current = targetChannelId;
    setVoiceConnection('connecting');
    setVoiceError('');
    setVoiceStats(EMPTY_VOICE_STATS);
    statsSampleRef.current = null;

    let room: Room | null = null;
    let localTrack: LocalAudioTrack | null = null;
    try {
      const data = await api.voiceToken(targetChannelId);
      const speakAllowed = data.canSpeak !== false;
      setCanSpeak(speakAllowed);
      canSpeakRef.current = speakAllowed;
      if (isStale()) return;
      // The mic test holds the device separately, so it stops before joining.
      stopMic();
      const { Room, RoomEvent, createLocalAudioTrack } = await import('livekit-client');
      if (isStale()) return;
      localTrack = await createLocalAudioTrack(micCaptureOptions(micSettingsRef.current));
      if (isStale()) {
        localTrack.stop();
        return;
      }
      if (!isMicEnabled(controlsRef.current)) await localTrack.mute();
      setMicPermission('granted');
      // Start background protection before connecting, so leaving the app
      // mid-connect does not kill the call.
      const backgroundStartedEarly = await startBackgroundCall();
      if (hasAndroidCallService() && !backgroundStartedEarly && !isStale()) {
        setBackgroundWarning('سرویس پس‌زمینه اندروید شروع نشد؛ تماس ممکن است با خروج از اپ قطع شود.');
      } else {
        setBackgroundWarning('');
      }

      room = new Room({
        // Adaptive stream and dynacast manage video layers. This is an
        // audio-only room, so both stay off.
        adaptiveStream: false,
        dynacast: false,
        audioCaptureDefaults: micCaptureOptions(micSettingsRef.current),
        publishDefaults: { ...MIC_PUBLISH, dtx: micPublishDtx(micSettingsRef.current) },
        stopLocalTrackOnUnpublish: true,
      });
      const activeRoom = room;
      roomRef.current = activeRoom;
      voiceChannelRef.current = targetChannelId;

      activeRoom.on(RoomEvent.Connected, () => {
        if (roomRef.current === activeRoom) setVoiceConnection('connected');
        snapshotParticipants(activeRoom);
      });
      const onReconnecting = () => {
        if (roomRef.current !== activeRoom) return;
        setVoiceConnection('reconnecting');
        addClientLog('warn', 'voice.reconnecting', 'اتصال تماس صوتی قطع شد و وصل شدن دوباره شروع شد.');
      };
      activeRoom.on(RoomEvent.Reconnecting, onReconnecting);
      activeRoom.on(RoomEvent.SignalReconnecting, onReconnecting);
      activeRoom.on(RoomEvent.Reconnected, () => {
        if (roomRef.current === activeRoom) setVoiceConnection('connected');
        addClientLog('info', 'voice.reconnected', 'اتصال تماس صوتی دوباره برقرار شد.');
        snapshotParticipants(activeRoom);
      });
      activeRoom.on(RoomEvent.Disconnected, () => {
        if (roomRef.current !== activeRoom) return;
        roomRef.current = null;
        voiceChannelRef.current = null;
        cleanupRemoteAudio();
        setVoiceParticipants([]);
        setVoiceStats(EMPTY_VOICE_STATS);
        statsSampleRef.current = null;
        setAudioBlocked(false);
        setPttHeld(false);
        setVoiceConnection('disconnected');
        void stopBackgroundCall();
        addClientLog('warn', 'voice.disconnected', 'تماس صوتی از سمت سرور صدا قطع شد.');
      });
      activeRoom.on(RoomEvent.ParticipantConnected, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.ParticipantDisconnected, (participant) => {
        for (const [sid, entry] of remoteAudioRef.current) {
          if (entry.identity !== participant.identity) continue;
          entry.track.detach(entry.element);
          entry.element.pause();
          entry.element.srcObject = null;
          entry.element.remove();
          remoteAudioRef.current.delete(sid);
        }
        snapshotParticipants(activeRoom);
      });
      activeRoom.on(RoomEvent.ActiveSpeakersChanged, (speakers) => snapshotParticipants(activeRoom, speakers));
      activeRoom.on(RoomEvent.ConnectionQualityChanged, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.TrackMuted, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.TrackUnmuted, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.LocalTrackPublished, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.LocalTrackUnpublished, () => snapshotParticipants(activeRoom));
      activeRoom.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind === 'audio') {
          const existing = remoteAudioRef.current.get(publication.trackSid);
          if (existing) {
            existing.track.detach(existing.element);
            existing.element.remove();
          }
          const element = track.attach();
          element.autoplay = true;
          element.muted = controlsRef.current.deafened;
          element.style.display = 'none';
          element.dataset.sohbatRemoteAudio = publication.trackSid;
          document.body.appendChild(element);
          remoteAudioRef.current.set(publication.trackSid, { track, element, identity: participant.identity });
          void element.play().catch(() => setAudioBlocked(true));
        }
        snapshotParticipants(activeRoom);
      });
      activeRoom.on(RoomEvent.TrackUnsubscribed, (track, publication) => {
        const entry = remoteAudioRef.current.get(publication.trackSid);
        if (entry) {
          track.detach(entry.element);
          entry.element.pause();
          entry.element.srcObject = null;
          entry.element.remove();
          remoteAudioRef.current.delete(publication.trackSid);
        }
        snapshotParticipants(activeRoom);
      });
      activeRoom.on(RoomEvent.AudioPlaybackStatusChanged, (playing) => {
        if (roomRef.current === activeRoom) setAudioBlocked(!playing);
      });
      activeRoom.on(RoomEvent.MediaDevicesError, (err) => {
        if (roomRef.current === activeRoom) {
          setVoiceError('دسترسی به میکروفون انجام نشد. اجازه میکروفون مرورگر را بررسی کن.');
          addClientLog('error', 'voice.mediaDevicesError', 'دسترسی به میکروفون انجام نشد.', {
            context: { error: err instanceof Error ? err : String(err) },
          });
        }
      });

      await activeRoom.connect(data.url, data.token, { autoSubscribe: true });
      if (isStale()) {
        localTrack.stop();
        await activeRoom.disconnect(true).catch(() => undefined);
        return;
      }
      if (speakAllowed) {
        await activeRoom.localParticipant.publishTrack(localTrack, {
          ...MIC_PUBLISH, dtx: micPublishDtx(micSettingsRef.current),
        });
      } else {
        localTrack.stop();
      }
      if (isStale()) {
        await activeRoom.disconnect(true).catch(() => undefined);
        return;
      }
      setVoiceConnection('connected');
      snapshotParticipants(activeRoom);
      const backgroundStarted = await startBackgroundCall();
      if (hasAndroidCallService() && !backgroundStarted && !isStale()) {
        setBackgroundWarning('تماس وصل است، ولی سرویس پس‌زمینه اندروید شروع نشد. اجازه میکروفون و اعلان را بررسی کن.');
      }
      await applyMicState();
      try {
        await activeRoom.startAudio();
      } catch {
        setAudioBlocked(true);
      }
    } catch (err) {
      localTrack?.stop();
      if (isStale()) return;
      const failedRoom = room;
      if (failedRoom && roomRef.current === failedRoom) roomRef.current = null;
      voiceChannelRef.current = null;
      cleanupRemoteAudio();
      setVoiceParticipants([]);
      setVoiceStats(EMPTY_VOICE_STATS);
      statsSampleRef.current = null;
      setAudioBlocked(false);
      setPttHeld(false);
      void stopBackgroundCall();
      addClientLog('error', 'voice.connectFailed', 'ورود به تماس صوتی انجام نشد.', {
        requestId: err instanceof ApiError ? err.requestId : undefined,
        context: {
          error: err instanceof Error ? err : String(err),
          errorCode: err instanceof ApiError ? err.code : undefined,
          status: err instanceof ApiError ? err.status : undefined,
        },
      });
      if (failedRoom) await failedRoom.disconnect(true).catch(() => undefined);
      if (err instanceof ApiError && (err.status === 503 || err.code === 'voice_not_configured')) {
        setVoiceConnection('not_configured');
        setVoiceError('سرور صدا هنوز پیکربندی نشده است.');
      } else {
        setVoiceConnection('error');
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setVoiceError('اجازه میکروفون داده نشد. از تنظیمات مرورگر اجازه را فعال کن و دوباره وارد تماس شو.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setVoiceError('میکروفونی پیدا نشد. میکروفون را وصل کن و دوباره وارد تماس شو.');
        } else if (err instanceof ApiError) {
          setVoiceError(err.message);
        } else {
          setVoiceError('اتصال به سرور صدا انجام نشد. دوباره تلاش کن.');
        }
      }
    }
  }

  async function startMic() {
    setMicError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicPermission('unsupported');
      setMicError('مرورگرت دسترسی به میکروفون را پشتیبانی نمی‌کند.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: micCaptureOptions(micSettingsRef.current),
      });
      streamRef.current = stream;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      let last = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(buffer);
        let sum = 0;
        for (const value of buffer) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        const rms = Math.min(1, Math.sqrt(sum / buffer.length) * 3.2);
        if (Math.abs(rms - last) > 0.02) {
          last = rms;
          setLevel(rms);
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
      setMicOn(true);
      setMicPermission('granted');
    } catch {
      setMicPermission('denied');
      setMicError('اجازه میکروفون داده نشد. از تنظیمات اجازه را فعال کن و دوباره تلاش کن.');
    }
  }

  function logout(message = '') {
    void disconnectVoice();
    void stopBackgroundCall();
    stopMic();
    tokenStore.clear();
    setUser(null);
    setCommunities([]);
    setChannels([]);
    setPresence([]);
    setCommunityId(null);
    setChannelId(null);
    setModal(null);
    setView('app');
    setAuthNotice(message);
  }

  function handleServerChanged() {
    logout('آدرس سرور عوض شد. برای امنیت از حساب قبلی خارج شدی؛ حالا به سرور تازه وارد شو.');
  }

  if (booting) {
    return (
      <main className="boot" aria-busy="true">
        <Brand large />
        <p>در حال باز کردن صحبت...</p>
      </main>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        initialNotice={authNotice}
        onAuthed={(authedUser) => {
          setAuthNotice('');
          setUser(authedUser);
          setNotice(`خوش آمدی ${authedUser.displayName}`);
        }}
      />
    );
  }

  return (
    <div className="shell">
      <nav className="rail" aria-label="جمع‌ها">
        <div className="brand" title={`صحبت ${APP_VERSION}`}>
          <Brand />
          {speaking && <Pulse speaking level={level} />}
        </div>
        <div className="rail-list">
          {communities.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-item${item.id === communityId && view === 'app' ? ' is-active' : ''}`}
              onClick={() => {
                if (item.id !== communityId) void disconnectVoice();
                setCommunityId(item.id);
                setView('app');
                setMobileTab('channels');
              }}
              aria-label={item.name}
              aria-current={item.id === communityId && view === 'app' ? 'true' : undefined}
              title={item.name}
            >
              {initials(item.name)}
            </button>
          ))}
          {isAdmin && (
            <button type="button" className="rail-item rail-add" onClick={() => setModal('community')} aria-label="ساخت جمع تازه" title="ساخت جمع تازه">
              <Icon name="plus" />
            </button>
          )}
          <button type="button" className="rail-item rail-add" onClick={() => setModal('join')} aria-label="پیوستن با کد دعوت" title="پیوستن با کد دعوت">
            <Icon name="ticket" />
          </button>
        </div>
        <div className="rail-foot">
          {isAdmin && (
            <button
              type="button"
              className={`rail-item${view === 'admin' ? ' is-active' : ''}`}
              onClick={() => setView(view === 'admin' ? 'app' : 'admin')}
              aria-label="پنل مدیریت"
              aria-pressed={view === 'admin'}
              title="پنل مدیریت"
            >
              <Icon name="shield" />
            </button>
          )}
          <button
            type="button"
            className="rail-item"
            onClick={() => setModal('settings')}
            aria-label="تنظیمات سرور و لاگ"
            title="تنظیمات سرور و لاگ"
          >
            <Icon name="gear" />
          </button>
          <button type="button" className="rail-item" onClick={() => logout()} aria-label="خروج" title="خروج">
            <Icon name="logout" />
          </button>
          <div title={`${user.displayName} (${user.username})`}>
            <Avatar userId={user.id} name={user.displayName} hasAvatar={user.hasAvatar}
              avatarVersion={user.avatarVersion} className="rail-avatar" />
          </div>
        </div>
      </nav>

      {view === 'admin' && isAdmin ? (
        <AdminView
          currentUser={user}
          onBack={() => setView('app')}
          onServerChanged={handleServerChanged}
          onSelfRoleChanged={(role) => {
            setUser((current) => (current ? { ...current, role } : current));
            if (role !== 'admin') setView('app');
          }}
        />
      ) : (
        <>
          <aside className={`channels panel-mobile${mobileTab === 'channels' ? ' is-shown' : ''}`} aria-label="کانال‌ها">
            {community ? (
              <>
                <header className="channels-head">
                  <div>
                    <h1>{community.name}</h1>
                    <p>{community.memberCount.toLocaleString('fa-IR')} عضو</p>
                  </div>
                </header>
                <div className="channel-actions">
                  {permissions.createInvites && (
                    <button
                      type="button"
                      className="btn btn-soft"
                      onClick={async () => {
                        try {
                          const data = await api.createInvite(community.id);
                          setInvite(data.invite);
                          setCopied(false);
                          setModal('invite');
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'ساخت دعوت انجام نشد.');
                        }
                      }}
                    >
                      <Icon name="ticket" /> دعوت
                    </button>
                  )}
                  {permissions.manageChannels && (
                    <button type="button" className="btn btn-soft" onClick={() => setModal('channel')}>
                      <Icon name="plus" /> کانال
                    </button>
                  )}
                  <button type="button" className="btn btn-soft" onClick={() => setModal('manage')}>
                    <Icon name="users" /> اعضا و مجوزها
                  </button>
                </div>
                {!permissions.createInvites && !permissions.manageChannels && (
                  <p className="management-note">ساخت کانال و دعوت در این جمع برای تو فعال نیست.</p>
                )}
                {loadingChannels ? (
                  <p className="state-text" aria-busy="true">در حال آوردن کانال‌ها...</p>
                ) : channels.length === 0 ? (
                  <div className="empty-box">
                    <p>هنوز کانالی نیست.</p>
                    {permissions.manageChannels ? (
                      <button type="button" className="btn btn-primary" onClick={() => setModal('channel')}>
                        اولین کانال را بساز
                      </button>
                    ) : (
                      <p>کسی که مجوز مدیریت کانال دارد باید اولین کانال را بسازد.</p>
                    )}
                  </div>
                ) : (
                  <>
                    <ChannelGroup
                      title="کانال‌های صدا"
                      items={channels.filter((item) => item.type === 'voice')}
                      activeId={channelId}
                      onSelect={(id) => {
                        setChannelId(id);
                        setMobileTab('stage');
                      }}
                      canManage={permissions.manageChannels}
                      onRename={(item) => setRenameChannelTarget(item)}
                      onDelete={(item) => setDeleteChannelTarget(item)}
                    />
                    <ChannelGroup
                      title="کانال‌های متنی"
                      items={channels.filter((item) => item.type === 'text')}
                      activeId={channelId}
                      onSelect={(id) => {
                        setChannelId(id);
                        setMobileTab('stage');
                      }}
                      canManage={permissions.manageChannels}
                      onRename={(item) => setRenameChannelTarget(item)}
                      onDelete={(item) => setDeleteChannelTarget(item)}
                    />
                  </>
                )}
              </>
            ) : (
              <div className="empty-box">
                <h1>جمعی نداری</h1>
                <p>
                  {isAdmin
                    ? 'یک جمع برای رفقایت بساز یا با کد دعوت به جمعی بپیوند.'
                    : 'ساخت جمع با ادمین است. با کد دعوت به جمعی بپیوند.'}
                </p>
                {isAdmin && (
                  <button type="button" className="btn btn-primary" onClick={() => setModal('community')}>
                    ساخت جمع
                  </button>
                )}
                <button type="button" className="btn btn-soft" onClick={() => setModal('join')}>
                  پیوستن با کد دعوت
                </button>
              </div>
            )}
            <footer className="self-bar">
              <Avatar userId={user.id} name={user.displayName} hasAvatar={user.hasAvatar} avatarVersion={user.avatarVersion} />
              <span className="self-meta">
                <strong>
                  {user.displayName} {isAdmin && <AdminBadge />}
                </strong>
                <small dir="ltr">@{user.username}</small>
              </span>
              <span className={`health-dot is-${wsStatus}`} aria-hidden="true" />
              <span className="sr-only">{wsStatus === 'online' ? 'متصل' : wsStatus === 'connecting' ? 'در حال اتصال' : 'قطع'}</span>
            </footer>
          </aside>

          <main className={`stage panel-mobile${mobileTab === 'stage' ? ' is-shown' : ''}`}>
            {error && (
              <div className="banner banner-error" role="alert">
                <span>{error}</span>
                <button type="button" className="btn btn-soft" onClick={() => void loadCommunities()}>
                  تلاش دوباره
                </button>
              </div>
            )}
            {notice && (
              <div className="banner" role="status">
                <span>{notice}</span>
                <button type="button" className="icon-btn" onClick={() => setNotice('')} aria-label="بستن پیام">
                  <Icon name="x" />
                </button>
              </div>
            )}
            {loadingCommunities ? (
              <p className="state-text" aria-busy="true">در حال آوردن جمع‌ها...</p>
            ) : !community ? (
              <section className="stage-empty">
                <Pulse />
                <h2>صحبت از اینجا شروع می‌شود</h2>
                <p>
                  {isAdmin
                    ? 'جمعت را بساز، رفقا را با کد دعوت بیاور و وارد کانال صدا شو.'
                    : 'ساخت جمع با ادمین است. با کد دعوت به جمع بپیوند و وارد کانال صدا شو.'}
                </p>
                <div className="row-actions">
                  {isAdmin && (
                    <button type="button" className="btn btn-primary" onClick={() => setModal('community')}>
                      ساخت جمع
                    </button>
                  )}
                  <button type="button" className="btn btn-soft" onClick={() => setModal('join')}>
                    پیوستن با کد دعوت
                  </button>
                </div>
              </section>
            ) : !channel ? (
              <section className="stage-empty">
                <Pulse />
                <h2>کانالی انتخاب نشده است</h2>
                <p>
                  {isAdmin
                    ? 'از ستون کانال‌ها یکی را انتخاب کن یا کانال تازه بساز.'
                    : 'از ستون کانال‌ها یکی را انتخاب کن. ساخت کانال با ادمین است.'}
                </p>
                {permissions.manageChannels && (
                  <button type="button" className="btn btn-primary" onClick={() => setModal('channel')}>
                    ساخت کانال
                  </button>
                )}
              </section>
            ) : (
              <>
                <header className="stage-head">
                  <div>
                    <h2>
                      <Icon name={isVoice ? 'volume' : 'hash'} /> {channel.name}
                    </h2>
                    <p>{isVoice ? 'کانال صدا' : 'کانال متنی'} در {community.name}</p>
                  </div>
                  <div className="connection-chip">
                    <span className={`health-dot is-${wsStatus}`} aria-hidden="true" />
                    {wsStatus === 'online' ? 'حضور آنلاین وصل است' : wsStatus === 'connecting' ? 'در حال وصل شدن...' : 'حضور آنلاین قطع است'}
                  </div>
                </header>

                {micPermission !== 'granted' && (
                  <div className="mic-banner" role="alert">
                    <Icon name="micOff" />
                    <div>
                      <strong>
                        {micPermission === 'denied'
                          ? 'اجازه میکروفون رد شده است'
                          : micPermission === 'unsupported'
                            ? 'میکروفون در دسترس نیست'
                            : 'اجازه میکروفون هنوز داده نشده است'}
                      </strong>
                      <p>
                        {micPermission === 'unsupported'
                          ? 'میکروفون را وصل کن یا از مرورگر و دستگاهی استفاده کن که دسترسی میکروفون دارد.'
                          : 'برای تماس صوتی باید اجازه میکروفون فعال باشد.'}
                      </p>
                    </div>
                    {micPermission !== 'unsupported' && (
                      <button type="button" className="btn btn-primary" onClick={() => void askMicPermission()}>
                        تلاش دوباره
                      </button>
                    )}
                    {micPermission === 'denied' && hasNativeMicSettings() && (
                      <button type="button" className="btn btn-soft" onClick={() => void openMicSettings()}>
                        تنظیمات
                      </button>
                    )}
                  </div>
                )}
                {backgroundWarning && (
                  <div className="mic-banner" role="alert">
                    <Icon name="volume" />
                    <div>
                      <strong>پس‌زمینه تماس فعال نیست</strong>
                      <p>{backgroundWarning}</p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() =>
                        void startBackgroundCall().then((ok) => {
                          if (ok) setBackgroundWarning('');
                        })
                      }
                    >
                      فعال کردن
                    </button>
                  </div>
                )}

                {isVoice ? (
                  <section className="tiles" aria-label="افراد حاضر">
                    {inVoice
                      ? voiceParticipants.map((participant) => (
                          <article key={participant.identity} className={`tile${participant.isSpeaking ? ' is-speaking' : ''}`}>
                            <span className="tile-avatar">{initials(participant.name)}</span>
                            <strong>
                              {participant.name}
                              {participant.isLocal ? ' (تو)' : ''}
                            </strong>
                            <span className="tile-status">
                              {participant.isLocal && deafened
                                ? 'صدای بقیه قطع است'
                                : participant.isSpeaking
                                  ? 'در حال صحبت'
                                  : participant.micMuted
                                    ? 'میکروفون بسته است'
                                    : 'در تماس'}
                            </span>
                            <small>{qualityLabel(participant.quality)}</small>
                            {participant.isSpeaking && <Pulse level={0.45} speaking />}
                          </article>
                        ))
                      : members.map((member) => {
                          const isSelf = member.id === user.id;
                          return (
                            <article key={member.id} className={`tile${isSelf && speaking ? ' is-speaking' : ''}`}>
                              <Avatar userId={member.id} name={member.displayName} hasAvatar={member.hasAvatar} avatarVersion={member.avatarVersion} className="tile-avatar" />
                              <strong>
                                {member.displayName}
                                {isSelf ? ' (تو)' : ''} {member.role === 'admin' && <AdminBadge />}
                              </strong>
                              <small dir="ltr">{member.username ? `@${member.username}` : ''}</small>
                              <span className="tile-status">
                                {isSelf ? (deafened ? 'صدا قطع است' : muted ? 'میکروفون بسته است' : speaking ? 'در حال صحبت' : 'آنلاین') : 'آنلاین'}
                              </span>
                              {isSelf && <Pulse level={level} speaking={speaking} />}
                            </article>
                          );
                        })}
                  </section>
                ) : (
                  <ChatPanel channel={channel} user={user} permissions={permissions} />
                )}

                <section className="voice-console" aria-label="کنترل‌های صدا">
                  <div className="console-row">
                    <button
                      type="button"
                      className={`control-btn${muted ? ' is-off' : ''}`}
                      onClick={() => {
                        if (!muted) setPttHeld(false);
                        setMuted((value) => !value);
                      }}
                      disabled={!isVoice && !inVoice}
                      aria-pressed={muted}
                      title={!isVoice ? 'در کانال متنی کنترل صدا فعال نیست' : undefined}
                    >
                      <Icon name={muted ? 'micOff' : 'mic'} />
                      {inVoice && !canSpeak ? 'فقط شنونده' : muted ? 'باز کردن میکروفون' : 'بستن میکروفون'}
                    </button>
                    <button
                      type="button"
                      className={`control-btn${deafened ? ' is-off' : ''}`}
                      onClick={() => {
                        setDeafened((value) => !value);
                        if (!deafened) {
                          setPttHeld(false);
                          setMuted(true);
                        }
                      }}
                      disabled={!isVoice && !inVoice}
                      aria-pressed={deafened}
                      title={!isVoice ? 'در کانال متنی کنترل صدا فعال نیست' : undefined}
                    >
                      <Icon name="headphones" />
                      {deafened ? 'شنیدن صدا' : 'قطع صدای بقیه'}
                    </button>
                    <div className="mode-switch" role="group" aria-label="حالت صحبت">
                      <button
                        type="button"
                        className={mode === 'vad' ? 'is-active' : ''}
                        onClick={() => {
                          setPttHeld(false);
                          setMode('vad');
                        }}
                        aria-pressed={mode === 'vad'}
                        disabled={!isVoice && !inVoice}
                      >
                        خودکار
                      </button>
                      <button
                        type="button"
                        className={mode === 'ptt' ? 'is-active' : ''}
                        onClick={() => {
                          setPttHeld(false);
                          setMode('ptt');
                        }}
                        aria-pressed={mode === 'ptt'}
                        disabled={!isVoice && !inVoice}
                      >
                        نگه‌دار و بگو
                      </button>
                    </div>
                  </div>

                  {mode === 'ptt' && (
                    <button
                      type="button"
                      className={`ptt-btn${pttHeld ? ' is-held' : ''}`}
                      disabled={!isVoice || !inVoice || muted || deafened}
                      aria-pressed={pttHeld}
                      onPointerDown={() => setPttHeld(true)}
                      onPointerUp={() => setPttHeld(false)}
                      onPointerCancel={() => setPttHeld(false)}
                      onPointerLeave={() => setPttHeld(false)}
                      onKeyDown={(event) => {
                        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) setPttHeld(true);
                      }}
                      onKeyUp={() => setPttHeld(false)}
                      onBlur={() => setPttHeld(false)}
                    >
                      {!inVoice
                        ? 'اول وارد تماس شو'
                        : deafened
                          ? 'صدای بقیه قطع است'
                          : muted
                            ? 'میکروفون بسته است'
                            : pttHeld
                              ? 'داری صحبت می‌کنی'
                              : 'نگه دار و صحبت کن'}
                    </button>
                  )}

                  <div className="mic-test">
                    <div>
                      <strong>آزمایش میکروفون</strong>
                      <p>
                        {inVoice || voiceConnection === 'connecting'
                          ? 'هنگام تماس، آزمایش جدا فعال نیست تا میکروفون درگیر دو کار نشود.'
                          : micOn
                            ? 'حرف بزن؛ نوار باید با صدایت حرکت کند.'
                            : 'قبل از بازی، صدایت را همین‌جا چک کن.'}
                      </p>
                      {micError && (
                        <p className="field-error" role="alert">
                          {micError}
                        </p>
                      )}
                    </div>
                    <div className="level-meter" role="meter" aria-label="سطح صدای میکروفون" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
                      <span style={{ width: `${Math.round(level * 100)}%` }} />
                    </div>
                    <button
                      type="button"
                      className="btn btn-soft"
                      onClick={() => (micOn ? stopMic() : void startMic())}
                      disabled={!micOn && (inVoice || voiceConnection === 'connecting')}
                    >
                      {micOn ? 'پایان آزمایش' : 'شروع آزمایش'}
                    </button>
                  </div>

                  <div className="quality-box" aria-live="polite">
                    <div>
                      <strong>تماس صوتی</strong>
                      <p>
                        {!isVoice && 'برای تماس، یک کانال صدا انتخاب کن.'}
                        {isVoice && voiceConnection === 'disconnected' && 'به این کانال وصل نیستی. برای صحبت با بقیه وارد تماس شو.'}
                        {isVoice && voiceConnection === 'connecting' && 'در حال وصل شدن به سرور صدا...'}
                        {voiceConnection === 'connected' && (
                          <>
                            {voiceChannelName && !isVoice ? `در تماس ${voiceChannelName} هستی و هم‌زمان چت می‌کنی. ` : ''}
                            {deafened ? 'وصل هستی و صدای بقیه قطع است.' : !canSpeak ? 'وصل هستی و فقط شنونده‌ای؛ مجوز صحبت نداری.' : 'وصل هستی و صدای بقیه را می‌شنوی.'}
                            {' '}مدت تماس: <bdi>{formatCallDuration(callElapsed)}</bdi>
                          </>
                        )}
                        {isVoice && voiceConnection === 'reconnecting' && 'اتصال قطع شده و در حال وصل شدن دوباره است...'}
                        {isVoice && voiceConnection === 'not_configured' && 'سرور صدا هنوز پیکربندی نشده است.'}
                        {isVoice && voiceConnection === 'error' && (voiceError || 'اتصال به سرور صدا انجام نشد. دوباره تلاش کن.')}
                      </p>
                      {voiceError && voiceConnection !== 'error' && voiceConnection !== 'not_configured' && (
                        <p className="field-error" role="alert">
                          {voiceError}
                        </p>
                      )}
                      {audioBlocked && inVoice && (
                        <button
                          type="button"
                          className="btn btn-soft"
                          onClick={async () => {
                            try {
                              await roomRef.current?.startAudio();
                              for (const { element } of remoteAudioRef.current.values()) {
                                element.muted = deafened;
                                await element.play();
                              }
                              setAudioBlocked(false);
                            } catch {
                              setAudioBlocked(true);
                            }
                          }}
                        >
                          فعال کردن پخش صدا
                        </button>
                      )}
                    </div>
                    {inVoice || voiceConnection === 'connecting' ? (
                      <button
                        type="button"
                        className="btn btn-soft"
                        onClick={() => {
                          setVoiceError('');
                          void disconnectVoice();
                        }}
                      >
                        {voiceConnection === 'connecting' ? 'لغو اتصال' : 'خروج از تماس'}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-primary" onClick={() => void connectVoice()} disabled={!isVoice || !permissions.joinVoice}>
                        {permissions.joinVoice ? 'ورود به تماس صوتی' : 'مجوز ورود نداری'}
                      </button>
                    )}
                    <dl className="voice-stats" aria-label="آمار اندازه‌گیری شده تماس">
                      <div>
                        <dt>پینگ</dt>
                        <dd>
                          {formatStat(voiceStats.rttMs)} <small>میلی‌ثانیه</small>
                        </dd>
                      </div>
                      <div>
                        <dt>جیتر</dt>
                        <dd>
                          {formatStat(voiceStats.jitterMs)} <small>میلی‌ثانیه</small>
                        </dd>
                      </div>
                      <div>
                        <dt>از دست رفتن بسته</dt>
                        <dd>
                          {formatStat(voiceStats.packetLossPercent, 1)} <small>درصد</small>
                        </dd>
                      </div>
                      <div>
                        <dt>نرخ بیت</dt>
                        <dd>
                          {formatStat(voiceStats.bitrateKbps)} <small>کیلوبیت بر ثانیه</small>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </section>
              </>
            )}
          </main>

          <aside className={`members panel-mobile${mobileTab === 'members' ? ' is-shown' : ''}`} aria-label="اعضای آنلاین">
            <header>
              <h2>
                <Icon name="users" /> آنلاین
              </h2>
              <span>{members.length.toLocaleString('fa-IR')} نفر</span>
            </header>
            {members.length === 0 ? (
              <p className="state-text">کسی آنلاین نیست.</p>
            ) : (
              <ul className="member-list">
                {members.map((member) => (
                  <li key={member.id}>
                    <Avatar userId={member.id} name={member.displayName} hasAvatar={member.hasAvatar} avatarVersion={member.avatarVersion} />
                    <span className="member-meta">
                      <strong>
                        {member.displayName}
                        {member.id === user.id ? ' (تو)' : ''}{' '}
                        {member.role === 'admin' && <AdminBadge />}
                      </strong>
                      <small dir="ltr">{member.username ? `@${member.username}` : ''}</small>
                    </span>
                    <span className="health-dot is-online" aria-label="آنلاین" />
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </>
      )}

      <nav className="bottom-nav" aria-label="ناوبری اصلی">
        <button type="button" className={mobileTab === 'channels' && view === 'app' ? 'is-active' : ''} onClick={() => { setView('app'); setMobileTab('channels'); }} aria-current={mobileTab === 'channels' && view === 'app' ? 'true' : undefined}>
          <Icon name="hash" /> کانال‌ها
        </button>
        <button type="button" className={mobileTab === 'stage' && view === 'app' ? 'is-active' : ''} onClick={() => { setView('app'); setMobileTab('stage'); }} aria-current={mobileTab === 'stage' && view === 'app' ? 'true' : undefined}>
          <Icon name="volume" /> صحنه
        </button>
        <button type="button" className={mobileTab === 'members' && view === 'app' ? 'is-active' : ''} onClick={() => { setView('app'); setMobileTab('members'); }} aria-current={mobileTab === 'members' && view === 'app' ? 'true' : undefined}>
          <Icon name="users" /> اعضا
        </button>
        {isAdmin && (
          <button type="button" className={view === 'admin' ? 'is-active' : ''} onClick={() => setView('admin')} aria-current={view === 'admin' ? 'true' : undefined}>
            <Icon name="shield" /> پنل
          </button>
        )}
      </nav>

      {modal === 'community' && isAdmin && (
        <NameModal
          title="ساخت جمع تازه"
          label="نام جمع"
          placeholder="مثلا: تیم بدوارز"
          submitLabel="بساز"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            const data = await api.createCommunity(name);
            setCommunities((current) => [...current, data.community]);
            setCommunityId(data.community.id);
            setView('app');
            setMobileTab('channels');
            setModal(null);
            setNotice(`جمع ${data.community.name} ساخته شد.`);
          }}
        />
      )}
      {modal === 'channel' && community && permissions.manageChannels && (
        <ChannelModal
          onClose={() => setModal(null)}
          onSubmit={async (name, type) => {
            const data = await api.createChannel(community.id, name, type);
            setChannels((current) => (current.some((item) => item.id === data.channel.id) ? current : [...current, data.channel]));
            setChannelId(data.channel.id);
            setMobileTab('stage');
            setModal(null);
            setNotice(`کانال ${data.channel.name} ساخته شد.`);
          }}
        />
      )}
      {modal === 'join' && (
        <NameModal
          title="پیوستن با کد دعوت"
          label="کد دعوت"
          placeholder="کد را اینجا بچسبان"
          submitLabel="بپیوند"
          ltr
          onClose={() => setModal(null)}
          onSubmit={async (value) => {
            const code = parseInviteCode(value);
            if (!code) throw new Error('کد دعوت را وارد کن.');
            const data = await api.joinInvite(code);
            setCommunities((current) => (current.some((item) => item.id === data.community.id) ? current : [...current, data.community]));
            setCommunityId(data.community.id);
            setView('app');
            setMobileTab('channels');
            setModal(null);
            setNotice(`به ${data.community.name} پیوستی.`);
          }}
        />
      )}
      {micPromptOpen && !micPromptDismissed && micPermission !== 'granted' && (
        <Modal
          title="دسترسی میکروفون"
          onClose={() => {
            setMicPromptOpen(false);
            setMicPromptDismissed(true);
          }}
        >
          <div className="settings-stack">
            <p className="modal-text">
              برای تماس صوتی در صحبت به دسترسی میکروفون نیاز است. بدون این اجازه، بقیه صدایت را نمی‌شنوند.
              {micPermission === 'denied'
                ? ' الان اجازه میکروفون رد شده است؛ از تنظیمات برنامه یا مرورگر آن را فعال کن و بعد دوباره تلاش کن.'
                : ' با زدن دکمه زیر، درخواست اجازه میکروفون نمایش داده می‌شود.'}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => void askMicPermission()}
            >
              <Icon name="mic" /> اجازه میکروفون
            </button>
            {micPermission === 'denied' && hasNativeMicSettings() && (
              <button type="button" className="btn btn-soft btn-block" onClick={() => void openMicSettings()}>
                رفتن به تنظیمات
              </button>
            )}
            <button
              type="button"
              className="btn btn-soft btn-block"
              onClick={() => {
                setMicPromptOpen(false);
                setMicPromptDismissed(true);
              }}
            >
              فعلاً نه
            </button>
          </div>
        </Modal>
      )}
      {modal === 'settings' && (
        <Modal title="تنظیمات صحبت" onClose={() => setModal(null)}>
          <div className="settings-stack">
            <Brand />
            <AccountSettings user={user} onUserChanged={(next) => setUser(next)} />
            <MicSettingsUi settings={micSettings} onChange={changeMicSettings} />
            <AppIconChoice />
            <ServerAddressField onChanged={handleServerChanged} />
            <div>
              <strong>لاگ هوشمند این دستگاه</strong>
              <p className="modal-text">
                خطاهای رابط، API و تماس روی همین دستگاه نگه داشته می‌شوند. رمز عبور و توکن داخل لاگ نوشته نمی‌شود.
              </p>
              <LocalLogActions />
            </div>
          </div>
        </Modal>
      )}
      {modal === 'invite' && invite && (
        <Modal title="کد دعوت" onClose={() => setModal(null)}>
          <p className="modal-text">این کد را برای رفیقت بفرست تا به جمع بپیوندد.</p>
          <div className="invite-code" dir="ltr">
            {invite.code}
          </div>
          <p className="modal-text">
            اعتبار تا {new Date(invite.expiresAt).toLocaleString('fa-IR')}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(invite.code);
                setCopied(true);
              } catch {
                setCopied(false);
                setError('کپی خودکار انجام نشد. کد را دستی انتخاب و کپی کن.');
              }
            }}
          >
            {copied ? <Icon name="check" /> : <Icon name="copy" />}
            {copied ? 'کپی شد' : 'کپی کد دعوت'}
          </button>
        </Modal>
      )}
      {modal === 'manage' && community && (
        <ManagementModal
          community={community}
          user={user}
          permissions={permissions}
          onClose={() => setModal(null)}
          onChanged={() => void loadCommunities(community.id)}
          onGone={() => {
            setModal(null);
            void disconnectVoice();
            setCommunityId(null);
            void loadCommunities();
          }}
        />
      )}
      {renameChannelTarget && (
        <NameModal
          title="تغییر نام کانال"
          label="نام تازه کانال"
          placeholder={renameChannelTarget.name}
          submitLabel="ذخیره نام"
          onClose={() => setRenameChannelTarget(null)}
          onSubmit={async (name) => {
            const data = await api.renameChannel(renameChannelTarget.id, name);
            setChannels((current) => current.map((item) => (item.id === data.channel.id ? data.channel : item)));
            setRenameChannelTarget(null);
            setNotice(`نام کانال به ${data.channel.name} عوض شد.`);
          }}
        />
      )}
      {deleteChannelTarget && (
        <ConfirmDialog
          title="حذف کانال"
          body={`${deleteChannelTarget.name} برای همیشه حذف می‌شود${deleteChannelTarget.type === 'text' ? ' و همه پیام‌هایش پاک می‌شود' : ''}. برگشتی ندارد.`}
          confirmLabel="حذف کانال"
          onCancel={() => setDeleteChannelTarget(null)}
          onConfirm={async () => {
            await api.deleteChannel(deleteChannelTarget.id);
            if (voiceChannelRef.current === deleteChannelTarget.id) await disconnectVoice();
            setChannels((current) => current.filter((item) => item.id !== deleteChannelTarget.id));
            if (channelId === deleteChannelTarget.id) setChannelId(null);
            setDeleteChannelTarget(null);
            setNotice('کانال حذف شد.');
          }}
        />
      )}
    </div>
  );
}

function ChannelGroup({
  title,
  items,
  activeId,
  onSelect,
  canManage = false,
  onRename,
  onDelete,
}: {
  title: string;
  items: Channel[];
  activeId: string | null;
  onSelect: (id: string) => void;
  canManage?: boolean;
  onRename?: (channel: Channel) => void;
  onDelete?: (channel: Channel) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section className="channel-group">
      <h2>{title}</h2>
      <ul>
        {items.map((item) => (
          <li key={item.id} className="channel-row">
            <button type="button" className={item.id === activeId ? 'is-active' : ''} onClick={() => onSelect(item.id)} aria-current={item.id === activeId ? 'true' : undefined}>
              <Icon name={item.type === 'voice' ? 'volume' : 'hash'} />
              <span>{item.name}</span>
            </button>
            {canManage && (
              <span className="channel-row-actions">
                <button type="button" className="mini-btn" aria-label={`تغییر نام ${item.name}`}
                  onClick={() => onRename?.(item)}>نام</button>
                <button type="button" className="mini-btn is-danger" aria-label={`حذف ${item.name}`}
                  onClick={() => onDelete?.(item)}>حذف</button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function NameModal({
  title,
  label,
  placeholder,
  submitLabel,
  ltr = false,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  ltr?: boolean;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!value.trim()) {
      setFormError(`${label} را وارد کن.`);
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      await onSubmit(value.trim());
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'انجام نشد. دوباره تلاش کن.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label className="field">
          <span>{label}</span>
          <input value={value} onChange={(event) => setValue(event.target.value)} placeholder={placeholder} dir={ltr ? 'ltr' : 'auto'} autoFocus />
        </label>
        {formError && (
          <p className="field-error" role="alert">
            {formError}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'در حال انجام...' : submitLabel}
        </button>
      </form>
    </Modal>
  );
}

function ChannelModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (name: string, type: Channel['type']) => Promise<void> }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<Channel['type']>('voice');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setFormError('نام کانال را وارد کن.');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      await onSubmit(name.trim(), type);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'ساخت کانال انجام نشد.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="کانال تازه" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label className="field">
          <span>نام کانال</span>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="مثلا: لابی بازی" autoFocus />
        </label>
        <fieldset className="field">
          <legend>نوع کانال</legend>
          <div className="mode-switch">
            <button type="button" className={type === 'voice' ? 'is-active' : ''} onClick={() => setType('voice')} aria-pressed={type === 'voice'}>
              <Icon name="volume" /> صدا
            </button>
            <button type="button" className={type === 'text' ? 'is-active' : ''} onClick={() => setType('text')} aria-pressed={type === 'text'}>
              <Icon name="hash" /> متنی
            </button>
          </div>
        </fieldset>
        {formError && (
          <p className="field-error" role="alert">
            {formError}
          </p>
        )}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'در حال ساخت...' : 'بساز'}
        </button>
      </form>
    </Modal>
  );
}

function AdminView({
  currentUser,
  onBack,
  onServerChanged,
  onSelfRoleChanged,
}: {
  currentUser: User;
  onBack: () => void;
  onServerChanged: () => void;
  onSelfRoleChanged: (role: User['role']) => void;
}) {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [usersError, setUsersError] = useState('');
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<AdminErrorSummary[]>([]);
  const [localLogs, setLocalLogs] = useState<ClientLogEntry[]>(() => readClientLogs());
  const [loading, setLoading] = useState(true);
  const [adminError, setAdminError] = useState('');
  const [serverErrorsError, setServerErrorsError] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setAdminError('');
    setUsersError('');
    setServerErrorsError('');
    setLocalLogs(readClientLogs());
    try {
      const overview = await api.adminOverview();
      setData(overview);
      try {
        const result = await api.adminUsers();
        setUsers(result.users);
      } catch {
        setUsers([]);
        setUsersError('آوردن فهرست کاربران انجام نشد.');
      }
      try {
        const errors = await api.adminErrors(50);
        setServerErrors(errors.errors);
      } catch (err) {
        setServerErrors([]);
        setServerErrorsError(
          err instanceof ApiError && err.status === 404
            ? 'این سرور هنوز بخش خطاهای هوشمند را ندارد. سرور را به نسخه تازه به‌روز کن.'
            : 'آوردن خطاهای سرور انجام نشد.',
        );
      }
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'آوردن آمار پنل انجام نشد.');
    } finally {
      setLocalLogs(readClientLogs());
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const rows = data
    ? [
        { label: 'کاربرها', value: data.users, note: 'حساب‌های ثبت شده در سامانه' },
        { label: 'جمع‌ها', value: data.communities, note: 'جمع‌های ساخته شده' },
        { label: 'کانال‌ها', value: data.channels, note: 'کانال‌های صدا و متنی' },
        { label: 'آنلاین', value: data.online, note: 'حضور فعلی از سرور' },
      ]
    : [];
  const adminCount = users.filter((item) => item.role === 'admin').length;
  const changeRole = async (target: User) => {
    const nextRole: User['role'] = target.role === 'admin' ? 'user' : 'admin';
    setRoleBusyId(target.id);
    setUsersError('');
    try {
      const result = await api.setUserRole(target.id, nextRole);
      setUsers((current) =>
        current.map((item) => (item.id === result.user.id ? result.user : item)),
      );
      if (result.user.id === currentUser.id) onSelfRoleChanged(result.user.role);
    } catch (err) {
      setUsersError(err instanceof Error ? err.message : 'تغییر نقش انجام نشد.');
    } finally {
      setRoleBusyId(null);
    }
  };
  return (
    <main className="admin">
      <header className="stage-head">
        <div>
          <Brand />
          <h1>پنل مدیریت</h1>
          <p>عددها و خطاهای سرور مستقیم از API می‌آیند. نسخه {APP_VERSION}</p>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-soft" onClick={() => void load()} disabled={loading}>
            تازه‌سازی
          </button>
          <button type="button" className="btn btn-primary" onClick={onBack}>
            برگشت به صحبت
          </button>
        </div>
      </header>
      {loading ? (
        <p className="state-text" aria-busy="true">در حال آوردن آمار و خطاها...</p>
      ) : adminError ? (
        <div className="empty-box" role="alert">
          <p>{adminError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            تلاش دوباره
          </button>
        </div>
      ) : (
        <>
          <section className="admin-rows" aria-label="آمار سامانه">
            {rows.map((row) => (
              <article key={row.label} className="admin-row">
                <div>
                  <h2>{row.label}</h2>
                  <p>{row.note}</p>
                </div>
                <strong>{row.value.toLocaleString('fa-IR')}</strong>
              </article>
            ))}
          </section>

          <section className="admin-panel" aria-label="مدیریت کاربران">
            <h2>کاربران و ادمین‌ها</h2>
            <p className="modal-text">
              فقط ادمین می‌تواند جمع، کانال و کد دعوت بسازد. آخرین ادمین قابل تنزل نیست.
            </p>
            {usersError && (
              <p className="field-error" role="alert">
                {usersError}
              </p>
            )}
            {users.length === 0 ? (
              <p className="state-text">کاربری برای نمایش نیست.</p>
            ) : (
              <ul className="admin-user-list">
                {users.map((item) => {
                  const isLastAdmin = item.role === 'admin' && adminCount <= 1;
                  return (
                    <li key={item.id}>
                      <span className="avatar">{initials(item.displayName)}</span>
                      <span className="member-meta">
                        <strong>
                          {item.displayName}
                          {item.id === currentUser.id ? ' (تو)' : ''}{' '}
                          {item.role === 'admin' && <AdminBadge />}
                        </strong>
                        <small dir="ltr">@{item.username}</small>
                      </span>
                      <button
                        type="button"
                        className="btn btn-soft"
                        disabled={roleBusyId === item.id || isLastAdmin}
                        title={isLastAdmin ? 'آخرین ادمین را نمی‌شود تنزل داد' : undefined}
                        onClick={() => void changeRole(item)}
                      >
                        {roleBusyId === item.id
                          ? 'در حال تغییر...'
                          : item.role === 'admin'
                            ? 'کاربر عادی شود'
                            : 'ادمین شود'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="admin-panel" aria-label="تنظیمات سرور">
            <h2>سرور صحبت</h2>
            <ServerAddressField onChanged={onServerChanged} compact />
          </section>

          <section className="admin-panel" aria-label="خطاهای اخیر سرور">
            <h2>خطاهای اخیر سرور</h2>
            {serverErrorsError ? (
              <p className="field-error" role="alert">
                {serverErrorsError}
              </p>
            ) : serverErrors.length === 0 ? (
              <p className="state-text">خطای ثبت‌شده‌ای روی سرور نیست.</p>
            ) : (
              <ul className="log-list">
                {serverErrors.map((item) => (
                  <li key={item.fingerprint}>
                    <div>
                      <strong dir="ltr">{item.event}</strong>
                      <span>{item.message}</span>
                      <small>
                        {new Date(item.lastSeen).toLocaleString('fa-IR')}
                        {item.route ? ` | ${item.route}` : ''}
                        {item.status ? ` | ${item.status.toLocaleString('fa-IR')}` : ''}
                        {item.lastRequestId ? ` | کد پیگیری: ${item.lastRequestId}` : ''}
                      </small>
                    </div>
                    <b>{item.count.toLocaleString('fa-IR')} بار</b>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="admin-panel" aria-label="لاگ هوشمند این دستگاه">
            <h2>لاگ هوشمند این دستگاه</h2>
            <p className="modal-text">
              آخرین {localLogs.length.toLocaleString('fa-IR')} رویداد این دستگاه. رمز عبور، توکن و کد دعوت داخل لاگ نیست.
            </p>
            <LocalLogActions onCleared={() => setLocalLogs([])} />
            {localLogs.length === 0 ? (
              <p className="state-text">لاگی روی این دستگاه نیست.</p>
            ) : (
              <ul className="log-list">
                {[...localLogs].reverse().slice(0, 30).map((item, index) => (
                  <li key={`${item.timestamp}-${index}`}>
                    <div>
                      <strong dir="ltr">{item.event}</strong>
                      <span>{item.message}</span>
                      <small>
                        {new Date(item.timestamp).toLocaleString('fa-IR')}
                        {item.requestId ? ` | کد پیگیری: ${item.requestId}` : ''}
                      </small>
                    </div>
                    <b>{item.level === 'error' ? 'خطا' : item.level === 'warn' ? 'هشدار' : 'رویداد'}</b>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}

function AuthScreen({
  onAuthed,
  initialNotice = '',
}: {
  onAuthed: (user: User) => void;
  initialNotice?: string;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [serverNotice, setServerNotice] = useState(initialNotice);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (username.trim().length < 3) {
      setFormError('نام کاربری باید دست‌کم ۳ حرف باشد.');
      return;
    }
    if (mode === 'register' && !displayName.trim()) {
      setFormError('نامی که رفقا می‌بینند را وارد کن.');
      return;
    }
    if (password.length < 6) {
      setFormError('رمز عبور باید دست‌کم ۶ حرف باشد.');
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const data =
        mode === 'register'
          ? await api.register(username.trim(), displayName.trim(), password)
          : await api.login(username.trim(), password);
      tokenStore.set(data.token);
      onAuthed(data.user);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'ورود انجام نشد. دوباره تلاش کن.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <section className="auth-intro">
        <Brand large />
        <h1>صدای رفقا، بدون معطلی وسط بازی</h1>
        <p>جمع بساز، کانال صدا باز کن و با کد دعوت تیم را دور هم جمع کن.</p>
        <ul className="auth-points">
          <li>کانال صدا برای هر تیم و هر بازی</li>
          <li>حضور آنلاین و کد دعوت ساده</li>
          <li>آزمایش میکروفون قبل از شروع</li>
        </ul>
      </section>
      <section className="auth-card" aria-label={mode === 'login' ? 'ورود' : 'ساخت حساب'}>
        <div className="mode-switch auth-switch" role="group" aria-label="ورود یا ساخت حساب">
          <button type="button" className={mode === 'login' ? 'is-active' : ''} onClick={() => setMode('login')} aria-pressed={mode === 'login'}>
            ورود
          </button>
          <button type="button" className={mode === 'register' ? 'is-active' : ''} onClick={() => setMode('register')} aria-pressed={mode === 'register'}>
            ساخت حساب
          </button>
        </div>
        <form onSubmit={submit} noValidate>
          {mode === 'register' && (
            <label className="field">
              <span>نام نمایشی</span>
              <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="مثلا: امیر" autoComplete="name" />
            </label>
          )}
          <label className="field">
            <span>نام کاربری</span>
            <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="amir" dir="ltr" autoComplete="username" />
          </label>
          <label className="field">
            <span>رمز عبور</span>
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              dir="ltr"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            />
          </label>
          {formError && (
            <p className="field-error" role="alert">
              {formError}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'در حال انجام...' : mode === 'login' ? 'وارد صحبت شو' : 'حسابم را بساز'}
          </button>
        </form>
        <div className="auth-server">
          {serverNotice && (
            <p className="server-saved" role="status">
              {serverNotice}
            </p>
          )}
          <ServerAddressField
            compact
            onChanged={() => {
              tokenStore.clear();
              setServerNotice('آدرس سرور ذخیره شد. حالا به همین سرور وارد شو.');
            }}
          />
          <p className="version-line" dir="ltr">
            SohBat {APP_VERSION}
          </p>
        </div>
      </section>
    </main>
  );
}
