import { addClientLog } from './lib/clientLog';
import { getDefaultApiUrl, getStoredApiUrl, setStoredApiUrl } from './lib/serverAddress';
import type { AdminErrorSummary, AdminOverview, Channel, ChatMessage, Community, CommunityMember, Invite, InviteStatus, MemberPermissions, User } from './types';

const BUILD_API_URL = getDefaultApiUrl(import.meta.env.VITE_API_URL as string | undefined);
const TOKEN_KEY = 'sohbat.token';

/** Current API origin, read fresh so a server change applies immediately. */
export function getApiUrl(): string {
  return getStoredApiUrl(BUILD_API_URL);
}

export function setApiUrl(input: string): string {
  return setStoredApiUrl(input);
}

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  status: number;
  code: string;
  requestId?: string;
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

function routeTemplate(path: string): string {
  return path
    .replace(/\/api\/invites\/[^/]+/g, '/api/invites/:code')
    .replace(/\/api\/communities\/[^/]+/g, '/api/communities/:id')
    .replace(/\/api\/voice\/[^/]+/g, '/api/voice/:channelId')
    .replace(/\/api\/channels\/[^/]+/g, '/api/channels/:channelId')
    .replace(/\/api\/users\/[^/]+/g, '/api/users/:id')
    .split('?')[0];
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  const method = options.method ?? 'GET';
  let response: Response;
  try {
    response = await fetch(`${getApiUrl()}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers ?? {}),
      },
    });
  } catch {
    const error = new ApiError(
      0,
      'network_error',
      'به سرور وصل نشدیم. آدرس سرور را بررسی کن و مطمئن شو روشن است.',
    );
    addClientLog('error', 'api.networkError', error.message, {
      context: { method, route: routeTemplate(path), server: getApiUrl() },
    });
    throw error;
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof data.error === 'string' ? data.error : 'request_failed';
    const requestId =
      typeof data.requestId === 'string'
        ? data.requestId
        : (response.headers.get('x-request-id') ?? undefined);
    const serverMessage = typeof data.message === 'string' && data.message ? data.message : null;
    const error = new ApiError(response.status, code, serverMessage ?? messageFor(code, response.status), requestId);
    addClientLog(response.status >= 500 ? 'error' : 'warn', 'api.requestFailed', error.message, {
      requestId,
      context: { method, route: routeTemplate(path), status: response.status, errorCode: code },
    });
    throw error;
  }
  return data as T;
}

function messageFor(code: string, status: number): string {
  if (code === 'admin_required') return 'فقط ادمین می‌تواند این کار را انجام دهد.';
  if (code === 'permission_denied') return 'مجوز این کار را نداری.';
  if (code === 'admin_protected') return 'ادمین سرور را نمی‌شود محدود یا حذف کرد.';
  if (code === 'last_member') return 'تنها عضو جمع هستی؛ برای پایان دادن، جمع را حذف کن.';
  if (code === 'not_text_channel') return 'این کانال متنی نیست.';
  if (code === 'avatar_too_large') return 'عکس پروفایل خیلی بزرگ است.';
  if (code === 'invalid_avatar') return 'این فایل عکس معتبر نیست.';
  if (code === 'last_admin') return 'آخرین ادمین را نمی‌شود به کاربر عادی تبدیل کرد.';
  if (code === 'voice_not_configured') return 'سرور صدا هنوز پیکربندی نشده است.';
  if (status === 401) return 'نام کاربری یا رمز عبور درست نیست، یا نشستت تمام شده است.';
  if (status === 403) return 'برای این کار دسترسی نداری.';
  if (status === 404) return 'موردی که دنبالش بودی پیدا نشد. کد دعوت را دوباره بررسی کن.';
  if (status === 409) return 'این نام قبلا گرفته شده است. یک نام دیگر انتخاب کن.';
  if (status === 400) return 'اطلاعات وارد شده کامل یا درست نیست.';
  return 'درخواست انجام نشد. کمی بعد دوباره تلاش کن.';
}

export const api = {
  register: (username: string, displayName: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, displayName, password }),
    }),
  login: (username: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  me: () => request<{ user: User }>('/api/me'),
  communities: () => request<{ communities: Community[] }>('/api/communities'),
  createCommunity: (name: string) =>
    request<{ community: Community }>('/api/communities', { method: 'POST', body: JSON.stringify({ name }) }),
  channels: (communityId: string) =>
    request<{ channels: Channel[] }>(`/api/communities/${encodeURIComponent(communityId)}/channels`),
  createChannel: (communityId: string, name: string, type: Channel['type']) =>
    request<{ channel: Channel }>(`/api/communities/${encodeURIComponent(communityId)}/channels`, {
      method: 'POST',
      body: JSON.stringify({ name, type }),
    }),
  createInvite: (communityId: string) =>
    request<{ invite: Invite }>(`/api/communities/${encodeURIComponent(communityId)}/invites`, { method: 'POST' }),
  joinInvite: (code: string) =>
    request<{ community: Community }>(`/api/invites/${encodeURIComponent(code)}/join`, { method: 'POST' }),
  voiceToken: (channelId: string) =>
    request<{ url: string; token: string; room: string; canSpeak?: boolean }>(`/api/voice/${encodeURIComponent(channelId)}/token`, {
      method: 'POST',
    }),

  updateDisplayName: (displayName: string) =>
    request<{ user: User }>('/api/me', { method: 'PATCH', body: JSON.stringify({ displayName }) }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true }>('/api/me/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  renameCommunity: (id: string, name: string) =>
    request<{ community: Community }>(`/api/communities/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify({ name }),
    }),
  deleteCommunity: (id: string) =>
    request<{ ok: true }>(`/api/communities/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  leaveCommunity: (id: string) =>
    request<{ ok: true }>(`/api/communities/${encodeURIComponent(id)}/leave`, { method: 'POST' }),
  members: (id: string) =>
    request<{ members: CommunityMember[]; myPermissions: MemberPermissions }>(
      `/api/communities/${encodeURIComponent(id)}/members`),
  setMemberPermissions: (id: string, userId: string, permissions: MemberPermissions) =>
    request<{ permissions: MemberPermissions }>(
      `/api/communities/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/permissions`,
      { method: 'PATCH', body: JSON.stringify(permissions) }),
  removeMember: (id: string, userId: string) =>
    request<{ ok: true }>(
      `/api/communities/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }),
  invites: (id: string) =>
    request<{ invites: InviteStatus[] }>(`/api/communities/${encodeURIComponent(id)}/invites`),
  revokeInvite: (id: string, inviteId: string) =>
    request<{ ok: true }>(
      `/api/communities/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}`,
      { method: 'DELETE' }),
  renameChannel: (channelId: string, name: string) =>
    request<{ channel: Channel }>(`/api/channels/${encodeURIComponent(channelId)}`, {
      method: 'PATCH', body: JSON.stringify({ name }),
    }),
  deleteChannel: (channelId: string) =>
    request<{ ok: true }>(`/api/channels/${encodeURIComponent(channelId)}`, { method: 'DELETE' }),
  messages: (channelId: string, params: { limit?: number; before?: number; after?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.limit) query.set('limit', String(params.limit));
    if (params.before !== undefined) query.set('before', String(params.before));
    if (params.after !== undefined) query.set('after', String(params.after));
    const suffix = query.toString() ? `?${query}` : '';
    return request<{ messages: ChatMessage[] }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages${suffix}`);
  },
  sendMessage: (channelId: string, body: string) =>
    request<{ message: ChatMessage }>(`/api/channels/${encodeURIComponent(channelId)}/messages`, {
      method: 'POST', body: JSON.stringify({ body }),
    }),
  editMessage: (channelId: string, messageId: string, body: string) =>
    request<{ message: ChatMessage }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteMessage: (channelId: string, messageId: string) =>
    request<{ ok: true }>(
      `/api/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' }),
  adminOverview: () => request<AdminOverview>('/api/admin/overview'),
  adminUsers: () => request<{ users: User[] }>('/api/admin/users'),
  setUserRole: (userId: string, role: User['role']) =>
    request<{ user: User }>(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  adminErrors: (limit = 50) =>
    request<{ errors: AdminErrorSummary[]; generatedAt: string }>(`/api/admin/errors?limit=${limit}`),
};

export function wsUrl(token: string): string {
  const base = getApiUrl().replace(/^http/, 'ws').replace(/\/$/, '');
  return `${base}/ws?token=${encodeURIComponent(token)}`;
}

/** Upload an already-compressed avatar image (raw binary, max 256KB server-side). */
export async function uploadAvatar(blob: Blob): Promise<{ user: User }> {
  const token = tokenStore.get();
  let response: Response;
  try {
    response = await fetch(`${getApiUrl()}/api/me/avatar`, {
      method: 'PUT',
      headers: {
        'Content-Type': blob.type || 'image/jpeg',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: blob,
    });
  } catch {
    throw new ApiError(0, 'network_error', 'به سرور وصل نشدیم. آدرس سرور را بررسی کن.');
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof data.error === 'string' ? data.error : 'request_failed';
    throw new ApiError(response.status, code, messageFor(code, response.status));
  }
  return data as { user: User };
}

export async function deleteAvatar(): Promise<{ user: User }> {
  return request<{ user: User }>('/api/me/avatar', { method: 'DELETE' });
}

/** Avatar bytes need the bearer token, so they cannot be a plain <img src>. */
export async function fetchAvatarBlob(userId: string, version: number): Promise<Blob | null> {
  const token = tokenStore.get();
  try {
    const response = await fetch(
      `${getApiUrl()}/api/users/${encodeURIComponent(userId)}/avatar?v=${version}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!response.ok) return null;
    return await response.blob();
  } catch {
    return null;
  }
}
