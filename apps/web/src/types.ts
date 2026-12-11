export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'user' | 'admin';
  createdAt: string;
  hasAvatar?: boolean;
  avatarVersion?: number;
}

export interface MemberPermissions {
  sendMessages: boolean;
  joinVoice: boolean;
  speak: boolean;
  createInvites: boolean;
  deleteOthersMessages: boolean;
  manageChannels: boolean;
}

export interface CommunityMember {
  user: User;
  membershipRole: 'owner' | 'member';
  joinedAt: string;
  permissions: MemberPermissions;
}

export interface InviteStatus {
  id: string;
  communityId: string;
  createdAt: string;
  expiresAt: string;
  active: boolean;
}

export interface ChatMessageAuthor {
  id: string;
  username: string;
  displayName: string;
  hasAvatar: boolean;
  avatarVersion: number;
}

export interface ChatMessage {
  id: string;
  seq: number;
  channelId: string;
  communityId: string;
  author: ChatMessageAuthor;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

export interface Community {
  id: string;
  name: string;
  ownerId: string;
  memberCount: number;
  createdAt: string;
  myPermissions?: MemberPermissions;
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
  hasAvatar?: boolean;
  avatarVersion?: number;
}
