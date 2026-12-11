export type UserRole = 'user' | 'admin';
export type ChannelType = 'voice' | 'text';
export type MembershipRole = 'owner' | 'member';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  /** True when the user currently has a profile picture on this server. */
  hasAvatar: boolean;
  /**
   * Monotonic avatar revision. Starts at 0, increments on every upload and
   * on deletion, so clients can cache-bust `GET /api/users/:id/avatar?v=…`
   * and tell a changed/removed avatar apart from a stale cached copy.
   */
  avatarVersion: number;
}

export type AvatarContentType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface StoredAvatar {
  userId: string;
  contentType: AvatarContentType;
  data: Buffer;
  byteSize: number;
  /** Strong ETag value (quoted) derived from the image bytes. */
  etag: string;
  version: number;
  updatedAt: string;
}

export interface MemberPermissions {
  sendMessages: boolean;
  joinVoice: boolean;
  speak: boolean;
  createInvites: boolean;
  deleteOthersMessages: boolean;
  manageChannels: boolean;
}

export const ALL_PERMISSIONS: MemberPermissions = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: true, deleteOthersMessages: true, manageChannels: true,
};

export const DEFAULT_PERMISSIONS: MemberPermissions = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: false, deleteOthersMessages: false, manageChannels: false,
};

export interface Community {
  id: string;
  name: string;
  ownerId: string;
  memberCount: number;
  createdAt: string;
  /** The requesting user's permissions in this community, when known. */
  myPermissions?: MemberPermissions;
}

export interface Channel {
  id: string;
  communityId: string;
  name: string;
  type: ChannelType;
  position: number;
  createdAt: string;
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
  /** Monotonic per-server sequence; the pagination/polling cursor. */
  seq: number;
  channelId: string;
  communityId: string;
  author: ChatMessageAuthor;
  body: string;
  createdAt: string;
  /** Set when the author edits the message; null for untouched messages. */
  editedAt: string | null;
}

export interface CommunityMember {
  user: User;
  membershipRole: MembershipRole;
  joinedAt: string;
  permissions: MemberPermissions;
}

/** Invite metadata for admins. The code itself is never stored or listed. */
export interface InviteStatus {
  id: string;
  communityId: string;
  createdAt: string;
  expiresAt: string;
  active: boolean;
}

export interface Invite {
  code: string;
  communityId: string;
  expiresAt: string;
}

export interface StoredUser extends User {
  passwordHash: string;
}

export interface StoredInvite {
  id: string;
  communityId: string;
  codeHash: string;
  expiresAt: string;
  createdAt: string;
}
