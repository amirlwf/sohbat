import type { ChatMessage, MemberPermissions, User } from '../types';

export const ALL_PERMISSIONS: MemberPermissions = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: true, deleteOthersMessages: true, manageChannels: true,
};
export const DEFAULT_PERMISSIONS: MemberPermissions = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: false, deleteOthersMessages: false, manageChannels: false,
};
export const PERMISSION_LABELS: { key: keyof MemberPermissions; label: string; hint: string }[] = [
  { key: 'sendMessages', label: 'ارسال پیام متنی', hint: 'در کانال‌های متنی پیام بفرستد' },
  { key: 'joinVoice', label: 'ورود به کانال صوتی', hint: 'وارد تماس صوتی شود' },
  { key: 'speak', label: 'صحبت کردن', hint: 'بدون آن فقط شنونده است' },
  { key: 'createInvites', label: 'ساخت دعوت', hint: 'کد دعوت تازه بسازد' },
  { key: 'deleteOthersMessages', label: 'حذف پیام دیگران', hint: 'پیام بقیه را در چت حذف کند' },
  { key: 'manageChannels', label: 'مدیریت کانال‌ها', hint: 'کانال بسازد، تغییر نام دهد و حذف کند' },
];

export function effectivePermissions(
  user: Pick<User, 'role'> | null,
  mine: MemberPermissions | undefined,
): MemberPermissions {
  if (user?.role === 'admin') return { ...ALL_PERMISSIONS };
  return mine ? { ...DEFAULT_PERMISSIONS, ...mine } : { ...DEFAULT_PERMISSIONS };
}

export function canDeleteMessage(
  user: Pick<User, 'id' | 'role'>,
  message: Pick<ChatMessage, 'author'>,
  perms: MemberPermissions,
): boolean {
  return message.author.id === user.id || user.role === 'admin' || perms.deleteOthersMessages;
}

/** Merge pages/live events by id, keep chronological seq order, cap memory. */
export function mergeMessages(current: ChatMessage[], incoming: ChatMessage[], cap = 300): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  const sorted = [...byId.values()].sort((a, b) => a.seq - b.seq);
  return sorted.length > cap ? sorted.slice(sorted.length - cap) : sorted;
}

export function validateMessageBody(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return 'پیام خالی است.';
  if (trimmed.length > 2000) return 'پیام خیلی بلند است؛ حداکثر ۲۰۰۰ حرف.';
  return null;
}

export type MicSensitivity = 'low' | 'medium' | 'high';
export interface MicSettings { noiseCancellation: boolean; sensitivity: MicSensitivity }
export const DEFAULT_MIC_SETTINGS: MicSettings = { noiseCancellation: true, sensitivity: 'high' };

export function micCaptureOptions(settings: MicSettings) {
  return {
    echoCancellation: true,
    noiseSuppression: settings.noiseCancellation,
    autoGainControl: settings.sensitivity !== 'low',
    channelCount: 1,
    sampleRate: 48000,
  };
}
/** High sensitivity keeps DTX off so quiet word onsets are not clipped. */
export function micPublishDtx(settings: MicSettings): boolean {
  return settings.sensitivity !== 'high';
}

export function formatCallDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const text = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return text.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
}

/** Crop transform clamp: frame is square, image scaled by zoom over cover-fit. */
export function clampCropOffset(
  frame: number, imgW: number, imgH: number, zoom: number, ox: number, oy: number,
): { x: number; y: number } {
  const scale = Math.max(frame / imgW, frame / imgH) * Math.max(1, zoom);
  const w = imgW * scale;
  const h = imgH * scale;
  return {
    x: Math.min(0, Math.max(frame - w, ox)),
    y: Math.min(0, Math.max(frame - h, oy)),
  };
}
