import { addClientLog } from './lib/clientLog';
import { getDefaultApiUrl, getStoredApiUrl, setStoredApiUrl } from './lib/serverAddress';
import type { AdminErrorSummary, AdminOverview, Channel, Community, Invite, User } from './types';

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
    const error = new ApiError(response.status, code, messageFor(code, response.status), requestId);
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
    request<{ url: string; token: string; room: string }>(`/api/voice/${encodeURIComponent(channelId)}/token`, {
      method: 'POST',
    }),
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
