export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'user' | 'admin';
  createdAt: string;
}

export interface Community {
  id: string;
  name: string;
  ownerId: string;
  memberCount: number;
  createdAt: string;
}

export interface Channel {
  id: string;
  communityId: string;
  name: string;
  type: 'voice' | 'text';
  position: number;
  createdAt: string;
}

export interface Invite {
  code: string;
  communityId: string;
  expiresAt: string;
}

export interface AdminOverview {
  users: number;
  communities: number;
  channels: number;
  online: number;
}

export interface AdminErrorSummary {
  fingerprint: string;
  level: string;
  event: string;
  message: string;
  errorCode?: string;
  route?: string;
  status?: number;
  count: number;
  firstSeen: string;
  lastSeen: string;
  lastRequestId?: string;
}

export interface PresenceUser {
  id: string;
  username: string;
  displayName: string;
  role?: User['role'];
}
