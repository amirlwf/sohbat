export type UserRole = 'user' | 'admin';
export type ChannelType = 'voice' | 'text';
export type MembershipRole = 'owner' | 'member';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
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
  type: ChannelType;
  position: number;
  createdAt: string;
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
