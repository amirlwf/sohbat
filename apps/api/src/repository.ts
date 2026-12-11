import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  AvatarContentType,
  Channel,
  ChannelType,
  ChatMessage,
  Community,
  CommunityMember,
  InviteStatus,
  MemberPermissions,
  MembershipRole,
  StoredAvatar,
  StoredInvite,
  StoredUser,
  User,
} from './types.js';
import { ALL_PERMISSIONS } from './types.js';

/**
 * Persistence boundary for phase 1.
 * The application depends on this interface, not on SQLite details, so a
 * PostgreSQL implementation can replace SqliteRepository without changing routes.
 */
export interface Repository {
  close(): Promise<void>;
  createUser(input: {
    id: string;
    username: string;
    displayName: string;
    passwordHash: string;
    createdAt: string;
  }): Promise<User>;
  findUserByUsername(username: string): Promise<StoredUser | undefined>;
  findUserById(id: string): Promise<User | undefined>;
  createSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: string;
    createdAt: string;
  }): Promise<void>;
  findUserBySessionTokenHash(tokenHash: string, nowIso: string): Promise<User | undefined>;
  createCommunity(input: {
    id: string;
    name: string;
    ownerId: string;
    createdAt: string;
  }): Promise<Community>;
  listCommunitiesForUser(userId: string): Promise<Community[]>;
  findCommunityById(id: string): Promise<Community | undefined>;
  renameCommunity(id: string, name: string): Promise<Community | undefined>;
  /** Transactional: messages, channels, invites, memberships, community. */
  deleteCommunity(id: string): Promise<boolean>;
  listMembers(communityId: string): Promise<CommunityMember[]>;
  getPermissions(communityId: string, userId: string): Promise<MemberPermissions | undefined>;
  setPermissions(
    communityId: string,
    userId: string,
    permissions: MemberPermissions,
  ): Promise<'updated' | 'not_member' | 'admin_protected'>;
  removeMember(
    communityId: string,
    userId: string,
  ): Promise<'removed' | 'not_member' | 'admin_protected'>;
  /**
   * Leave a community. Ownership passes to the earliest remaining member.
   * The last member cannot leave (delete the community instead), so a
   * community never ends up ownerless.
   */
  leaveCommunity(
    communityId: string,
    userId: string,
  ): Promise<'left' | 'not_member' | 'last_member'>;
  getMembershipRole(communityId: string, userId: string): Promise<MembershipRole | undefined>;
  listMemberIds(communityId: string): Promise<string[]>;
  addMember(communityId: string, userId: string, role: MembershipRole, createdAt: string): Promise<void>;
  listChannels(communityId: string): Promise<Channel[]>;
  createChannel(input: {
    id: string;
    communityId: string;
    name: string;
    type: ChannelType;
    createdAt: string;
  }): Promise<Channel>;
  findChannelById(id: string): Promise<Channel | undefined>;
  renameChannel(id: string, name: string): Promise<Channel | undefined>;
  /** Transactional: the channel and all of its messages. */
  deleteChannel(id: string): Promise<boolean>;
  createMessage(input: {
    id: string;
    channelId: string;
    authorId: string;
    body: string;
    createdAt: string;
  }): Promise<ChatMessage>;
  /**
   * Messages of one channel in ascending seq order. With `afterSeq` only
   * newer messages (polling), with `beforeSeq` the page just older than
   * the cursor, otherwise the latest page.
   */
  listMessages(
    channelId: string,
    options: { limit: number; beforeSeq?: number; afterSeq?: number },
  ): Promise<ChatMessage[]>;
  findMessageById(id: string): Promise<ChatMessage | undefined>;
  updateMessage(id: string, body: string, editedAt: string): Promise<ChatMessage | undefined>;
  deleteMessage(id: string): Promise<boolean>;
  createInvite(input: StoredInvite): Promise<void>;
  listInvites(communityId: string, nowIso: string): Promise<InviteStatus[]>;
  deleteInvite(communityId: string, inviteId: string): Promise<boolean>;
  updateDisplayName(userId: string, displayName: string): Promise<User | undefined>;
  /** New password hash; every other session is revoked, current stays. */
  changePassword(userId: string, passwordHash: string, keepTokenHash: string): Promise<boolean>;
  findStoredUserById(id: string): Promise<StoredUser | undefined>;
  findInviteByCodeHash(codeHash: string): Promise<StoredInvite | undefined>;
  counts(): Promise<{ users: number; communities: number; channels: number }>;
  listUsers(): Promise<User[]>;
  setUserRole(
    userId: string,
    role: User['role'],
  ): Promise<User | 'not_found' | 'last_admin'>;
  /**
   * Avatar storage decision: the (client-compressed, <=256KB) image is kept
   * as a BLOB in the same SQLite database as the rest of the server data.
   * That keeps profile pictures inside the normal database backup, avoids
   * orphaned files, and removes any filesystem path / traversal surface.
   */
  setAvatar(input: {
    userId: string;
    contentType: AvatarContentType;
    data: Buffer;
    etag: string;
    updatedAt: string;
  }): Promise<User | undefined>;
  /** Idempotent: deleting when no avatar exists still returns the user. */
  deleteAvatar(userId: string): Promise<User | undefined>;
  getAvatar(userId: string): Promise<StoredAvatar | undefined>;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: 'user' | 'admin';
  password_hash: string;
  created_at: string;
  avatar_version: number;
  has_avatar: number;
}

interface AvatarRow {
  user_id: string;
  content_type: AvatarContentType;
  data: Buffer;
  byte_size: number;
  etag: string;
  version: number;
  updated_at: string;
}

/** Every user read goes through this so hasAvatar/avatarVersion stay true. */
const USER_SELECT = `SELECT users.*,
  EXISTS(SELECT 1 FROM avatars WHERE avatars.user_id = users.id) AS has_avatar
  FROM users`;

interface CommunityRow {
  id: string;
  name: string;
  owner_id: string;
  member_count: number;
  created_at: string;
}

interface ChannelRow {
  id: string;
  community_id: string;
  name: string;
  type: ChannelType;
  position: number;
  created_at: string;
}

interface MessageRow {
  seq: number;
  id: string;
  channel_id: string;
  community_id: string;
  body: string;
  created_at: string;
  edited_at: string | null;
  author_id: string;
  author_username: string;
  author_display_name: string;
  author_avatar_version: number;
  author_has_avatar: number;
}

interface InviteRow {
  id: string;
  community_id: string;
  code_hash: string;
  expires_at: string;
  created_at: string;
}

const toUser = (row: UserRow): User => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  role: row.role,
  createdAt: row.created_at,
  hasAvatar: row.has_avatar === 1,
  avatarVersion: row.avatar_version ?? 0,
});

const toCommunity = (row: CommunityRow): Community => ({
  id: row.id,
  name: row.name,
  ownerId: row.owner_id,
  memberCount: row.member_count,
  createdAt: row.created_at,
});

const toChannel = (row: ChannelRow): Channel => ({
  id: row.id,
  communityId: row.community_id,
  name: row.name,
  type: row.type,
  position: row.position,
  createdAt: row.created_at,
});

const toMessage = (row: MessageRow): ChatMessage => ({
  id: row.id,
  seq: row.seq,
  channelId: row.channel_id,
  communityId: row.community_id,
  author: {
    id: row.author_id,
    username: row.author_username,
    displayName: row.author_display_name,
    hasAvatar: row.author_has_avatar === 1,
    avatarVersion: row.author_avatar_version ?? 0,
  },
  body: row.body,
  createdAt: row.created_at,
  editedAt: row.edited_at ?? null,
});

interface PermissionRow {
  can_send_messages: number;
  can_join_voice: number;
  can_speak: number;
  can_create_invites: number;
  can_delete_others_messages: number;
  can_manage_channels: number;
}

const PERMISSION_COLUMNS = `memberships.can_send_messages, memberships.can_join_voice,
  memberships.can_speak, memberships.can_create_invites,
  memberships.can_delete_others_messages, memberships.can_manage_channels`;

const toPermissions = (row: PermissionRow): MemberPermissions => ({
  sendMessages: row.can_send_messages === 1,
  joinVoice: row.can_join_voice === 1,
  speak: row.can_speak === 1,
  createInvites: row.can_create_invites === 1,
  deleteOthersMessages: row.can_delete_others_messages === 1,
  manageChannels: row.can_manage_channels === 1,
});

/** Message reads join the author so clients never need a second lookup. */
const MESSAGE_SELECT = `SELECT messages.seq, messages.id, messages.channel_id,
  channels.community_id, messages.body, messages.created_at, messages.edited_at,
  users.id AS author_id, users.username AS author_username,
  users.display_name AS author_display_name,
  users.avatar_version AS author_avatar_version,
  EXISTS(SELECT 1 FROM avatars WHERE avatars.user_id = users.id) AS author_has_avatar
  FROM messages
  JOIN channels ON channels.id = messages.channel_id
  JOIN users ON users.id = messages.author_id`;

export class SqliteRepository implements Repository {
  private readonly db: Database.Database;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    }
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
    this.migrate();
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS communities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memberships (
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
        created_at TEXT NOT NULL,
        PRIMARY KEY (community_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS memberships_user_id_idx ON memberships(user_id);

      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('voice', 'text')),
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS channels_community_position_idx
        ON channels(community_id, position);

      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS invites_community_id_idx ON invites(community_id);

      CREATE TABLE IF NOT EXISTS avatars (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
        data BLOB NOT NULL,
        byte_size INTEGER NOT NULL,
        etag TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    // Additive migration: text-channel chat. CREATE IF NOT EXISTS keeps
    // existing databases (and their data) untouched on upgrade.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_channel_seq_idx
        ON messages(channel_id, seq);
    `);
    // Additive migration: per-member permissions on the membership row.
    // Defaults match the old behaviour for ordinary members.
    const membershipColumns = this.db.pragma('table_info(memberships)') as Array<{ name: string }>;
    const permissionColumns: Array<[string, number]> = [
      ['can_send_messages', 1], ['can_join_voice', 1], ['can_speak', 1],
      ['can_create_invites', 0], ['can_delete_others_messages', 0],
      ['can_manage_channels', 0],
    ];
    for (const [column, fallback] of permissionColumns) {
      if (!membershipColumns.some((c) => c.name === column)) {
        this.db.exec(
          `ALTER TABLE memberships ADD COLUMN ${column} INTEGER NOT NULL DEFAULT ${fallback}`,
        );
      }
    }
    // Additive migration: edited chat messages.
    const messageColumns = this.db.pragma('table_info(messages)') as Array<{ name: string }>;
    if (!messageColumns.some((column) => column.name === 'edited_at')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN edited_at TEXT');
    }
    // Additive migration for databases created before avatars existed.
    const userColumns = this.db.pragma('table_info(users)') as Array<{ name: string }>;
    if (!userColumns.some((column) => column.name === 'avatar_version')) {
      this.db.exec(
        'ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0',
      );
    }
  }

  async createUser(input: Parameters<Repository['createUser']>[0]): Promise<User> {
    const create = this.db.transaction((): User => {
      const count = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as {
        count: number;
      };
      const role = count.count === 0 ? 'admin' : 'user';
      this.db
        .prepare(
          `INSERT INTO users (id, username, display_name, password_hash, role, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.username, input.displayName, input.passwordHash, role, input.createdAt);
      return {
        id: input.id,
        username: input.username,
        displayName: input.displayName,
        role,
        createdAt: input.createdAt,
        hasAvatar: false,
        avatarVersion: 0,
      };
    });
    return create();
  }

  async findUserByUsername(username: string): Promise<StoredUser | undefined> {
    const row = this.db
      .prepare(`${USER_SELECT} WHERE users.username = ? COLLATE NOCASE`)
      .get(username) as UserRow | undefined;
    return row ? { ...toUser(row), passwordHash: row.password_hash } : undefined;
  }

  async findUserById(id: string): Promise<User | undefined> {
    const row = this.db.prepare(`${USER_SELECT} WHERE users.id = ?`).get(id) as
      | UserRow
      | undefined;
    return row ? toUser(row) : undefined;
  }

  async createSession(input: Parameters<Repository['createSession']>[0]): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.userId, input.tokenHash, input.expiresAt, input.createdAt);
  }

  async findUserBySessionTokenHash(tokenHash: string, nowIso: string): Promise<User | undefined> {
    const row = this.db
      .prepare(
        `SELECT users.*,
           EXISTS(SELECT 1 FROM avatars WHERE avatars.user_id = users.id) AS has_avatar
         FROM sessions
         JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
      .get(tokenHash, nowIso) as UserRow | undefined;
    if (!row) {
      this.db
        .prepare('DELETE FROM sessions WHERE token_hash = ? AND expires_at <= ?')
        .run(tokenHash, nowIso);
      return undefined;
    }
    return toUser(row);
  }

  async createCommunity(input: Parameters<Repository['createCommunity']>[0]): Promise<Community> {
    const create = this.db.transaction((): Community => {
      this.db
        .prepare('INSERT INTO communities (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(input.id, input.name, input.ownerId, input.createdAt);
      this.db
        .prepare(
          `INSERT INTO memberships (community_id, user_id, role, created_at)
           VALUES (?, ?, 'owner', ?)`,
        )
        .run(input.id, input.ownerId, input.createdAt);
      return { ...input, memberCount: 1, myPermissions: ALL_PERMISSIONS };
    });
    return create();
  }

  async listCommunitiesForUser(userId: string): Promise<Community[]> {
    const rows = this.db
      .prepare(
        `SELECT communities.*, COUNT(all_members.user_id) AS member_count,
           mine.can_send_messages, mine.can_join_voice, mine.can_speak,
           mine.can_create_invites, mine.can_delete_others_messages,
           mine.can_manage_channels,
           (SELECT role FROM users WHERE users.id = ?) AS my_server_role
         FROM communities
         JOIN memberships AS mine
           ON mine.community_id = communities.id AND mine.user_id = ?
         JOIN memberships AS all_members
           ON all_members.community_id = communities.id
         GROUP BY communities.id
         ORDER BY communities.created_at ASC`,
      )
      .all(userId, userId) as Array<CommunityRow & PermissionRow & { my_server_role: string }>;
    return rows.map((row) => ({
      ...toCommunity(row),
      // A server admin can never be limited by membership permissions.
      myPermissions: row.my_server_role === 'admin' ? ALL_PERMISSIONS : toPermissions(row),
    }));
  }

  async findCommunityById(id: string): Promise<Community | undefined> {
    const row = this.db
      .prepare(
        `SELECT communities.*, COUNT(memberships.user_id) AS member_count
         FROM communities
         LEFT JOIN memberships ON memberships.community_id = communities.id
         WHERE communities.id = ?
         GROUP BY communities.id`,
      )
      .get(id) as CommunityRow | undefined;
    return row ? toCommunity(row) : undefined;
  }

  async getMembershipRole(communityId: string, userId: string): Promise<MembershipRole | undefined> {
    const row = this.db
      .prepare('SELECT role FROM memberships WHERE community_id = ? AND user_id = ?')
      .get(communityId, userId) as { role: MembershipRole } | undefined;
    return row?.role;
  }

  async listMemberIds(communityId: string): Promise<string[]> {
    const rows = this.db
      .prepare('SELECT user_id FROM memberships WHERE community_id = ?')
      .all(communityId) as Array<{ user_id: string }>;
    return rows.map((row) => row.user_id);
  }

  async addMember(
    communityId: string,
    userId: string,
    role: MembershipRole,
    createdAt: string,
  ): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO memberships (community_id, user_id, role, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(community_id, user_id) DO NOTHING`,
      )
      .run(communityId, userId, role, createdAt);
  }

  async listChannels(communityId: string): Promise<Channel[]> {
    const rows = this.db
      .prepare(
        'SELECT * FROM channels WHERE community_id = ? ORDER BY position ASC, created_at ASC',
      )
      .all(communityId) as ChannelRow[];
    return rows.map(toChannel);
  }

  async createChannel(input: Parameters<Repository['createChannel']>[0]): Promise<Channel> {
    const create = this.db.transaction((): Channel => {
      const row = this.db
        .prepare(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM channels WHERE community_id = ?',
        )
        .get(input.communityId) as { position: number };
      this.db
        .prepare(
          `INSERT INTO channels (id, community_id, name, type, position, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(input.id, input.communityId, input.name, input.type, row.position, input.createdAt);
      return { ...input, position: row.position };
    });
    return create();
  }

  async findChannelById(id: string): Promise<Channel | undefined> {
    const row = this.db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as
      | ChannelRow
      | undefined;
    return row ? toChannel(row) : undefined;
  }

  async createMessage(input: Parameters<Repository['createMessage']>[0]): Promise<ChatMessage> {
    const info = this.db
      .prepare(
        `INSERT INTO messages (id, channel_id, author_id, body, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.channelId, input.authorId, input.body, input.createdAt);
    const row = this.db
      .prepare(`${MESSAGE_SELECT} WHERE messages.seq = ?`)
      .get(Number(info.lastInsertRowid)) as MessageRow;
    return toMessage(row);
  }

  async listMessages(
    channelId: string,
    options: { limit: number; beforeSeq?: number; afterSeq?: number },
  ): Promise<ChatMessage[]> {
    if (options.afterSeq !== undefined) {
      const rows = this.db
        .prepare(
          `${MESSAGE_SELECT}
           WHERE messages.channel_id = ? AND messages.seq > ?
           ORDER BY messages.seq ASC LIMIT ?`,
        )
        .all(channelId, options.afterSeq, options.limit) as MessageRow[];
      return rows.map(toMessage);
    }
    // Latest page (or the page before the cursor): read newest-first with
    // the limit, then flip back to chronological order for the client.
    const rows = (
      options.beforeSeq !== undefined
        ? this.db
            .prepare(
              `${MESSAGE_SELECT}
               WHERE messages.channel_id = ? AND messages.seq < ?
               ORDER BY messages.seq DESC LIMIT ?`,
            )
            .all(channelId, options.beforeSeq, options.limit)
        : this.db
            .prepare(
              `${MESSAGE_SELECT}
               WHERE messages.channel_id = ?
               ORDER BY messages.seq DESC LIMIT ?`,
            )
            .all(channelId, options.limit)
    ) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  async renameCommunity(id: string, name: string): Promise<Community | undefined> {
    const info = this.db.prepare('UPDATE communities SET name = ? WHERE id = ?').run(name, id);
    return info.changes > 0 ? this.findCommunityById(id) : undefined;
  }

  async deleteCommunity(id: string): Promise<boolean> {
    const remove = this.db.transaction((): boolean => {
      const exists = this.db.prepare('SELECT id FROM communities WHERE id = ?').get(id);
      if (!exists) return false;
      // Explicit order inside one transaction; FK cascades are a backstop,
      // not the mechanism, so a partial delete can never be observed.
      this.db.prepare(
        'DELETE FROM messages WHERE channel_id IN (SELECT id FROM channels WHERE community_id = ?)',
      ).run(id);
      this.db.prepare('DELETE FROM invites WHERE community_id = ?').run(id);
      this.db.prepare('DELETE FROM channels WHERE community_id = ?').run(id);
      this.db.prepare('DELETE FROM memberships WHERE community_id = ?').run(id);
      this.db.prepare('DELETE FROM communities WHERE id = ?').run(id);
      return true;
    });
    return remove();
  }

  async listMembers(communityId: string): Promise<CommunityMember[]> {
    const rows = this.db.prepare(
      `SELECT users.*,
         EXISTS(SELECT 1 FROM avatars WHERE avatars.user_id = users.id) AS has_avatar,
         memberships.role AS membership_role, memberships.created_at AS joined_at,
         ${PERMISSION_COLUMNS}
       FROM memberships JOIN users ON users.id = memberships.user_id
       WHERE memberships.community_id = ?
       ORDER BY memberships.created_at ASC, users.username ASC`,
    ).all(communityId) as Array<
      UserRow & { membership_role: MembershipRole; joined_at: string } & PermissionRow
    >;
    return rows.map((row) => ({
      user: toUser(row),
      membershipRole: row.membership_role,
      joinedAt: row.joined_at,
      permissions: row.role === 'admin' ? ALL_PERMISSIONS : toPermissions(row),
    }));
  }

  async getPermissions(
    communityId: string, userId: string,
  ): Promise<MemberPermissions | undefined> {
    const row = this.db.prepare(
      `SELECT ${PERMISSION_COLUMNS}, users.role AS server_role
       FROM memberships JOIN users ON users.id = memberships.user_id
       WHERE memberships.community_id = ? AND memberships.user_id = ?`,
    ).get(communityId, userId) as (PermissionRow & { server_role: string }) | undefined;
    if (!row) return undefined;
    return row.server_role === 'admin' ? ALL_PERMISSIONS : toPermissions(row);
  }

  async setPermissions(
    communityId: string, userId: string, permissions: MemberPermissions,
  ): Promise<'updated' | 'not_member' | 'admin_protected'> {
    const update = this.db.transaction((): 'updated' | 'not_member' | 'admin_protected' => {
      const target = this.db.prepare(
        `SELECT users.role AS server_role FROM memberships
         JOIN users ON users.id = memberships.user_id
         WHERE memberships.community_id = ? AND memberships.user_id = ?`,
      ).get(communityId, userId) as { server_role: string } | undefined;
      if (!target) return 'not_member';
      if (target.server_role === 'admin') return 'admin_protected';
      this.db.prepare(
        `UPDATE memberships SET can_send_messages = ?, can_join_voice = ?,
           can_speak = ?, can_create_invites = ?, can_delete_others_messages = ?,
           can_manage_channels = ?
         WHERE community_id = ? AND user_id = ?`,
      ).run(
        permissions.sendMessages ? 1 : 0,
        permissions.joinVoice ? 1 : 0,
        permissions.speak ? 1 : 0,
        permissions.createInvites ? 1 : 0,
        permissions.deleteOthersMessages ? 1 : 0,
        permissions.manageChannels ? 1 : 0,
        communityId, userId,
      );
      return 'updated';
    });
    return update();
  }

  async removeMember(
    communityId: string,
    userId: string,
  ): Promise<'removed' | 'not_member' | 'admin_protected'> {
    const remove = this.db.transaction((): 'removed' | 'not_member' | 'admin_protected' => {
      const target = this.db.prepare(
        `SELECT users.role AS server_role FROM memberships
         JOIN users ON users.id = memberships.user_id
         WHERE memberships.community_id = ? AND memberships.user_id = ?`,
      ).get(communityId, userId) as { server_role: string } | undefined;
      if (!target) return 'not_member';
      // A server admin keeps access to every community they manage;
      // removing them here would be a lie, so refuse it outright.
      if (target.server_role === 'admin') return 'admin_protected';
      this.db.prepare('DELETE FROM memberships WHERE community_id = ? AND user_id = ?')
        .run(communityId, userId);
      return 'removed';
    });
    return remove();
  }

  async leaveCommunity(
    communityId: string,
    userId: string,
  ): Promise<'left' | 'not_member' | 'last_member'> {
    const leave = this.db.transaction((): 'left' | 'not_member' | 'last_member' => {
      const mine = this.db.prepare(
        'SELECT role FROM memberships WHERE community_id = ? AND user_id = ?',
      ).get(communityId, userId) as { role: MembershipRole } | undefined;
      if (!mine) return 'not_member';
      const others = this.db.prepare(
        `SELECT user_id FROM memberships
         WHERE community_id = ? AND user_id != ?
         ORDER BY created_at ASC, user_id ASC`,
      ).all(communityId, userId) as Array<{ user_id: string }>;
      if (others.length === 0) return 'last_member';
      this.db.prepare('DELETE FROM memberships WHERE community_id = ? AND user_id = ?')
        .run(communityId, userId);
      if (mine.role === 'owner') {
        const nextOwner = others[0]!.user_id;
        this.db.prepare(
          "UPDATE memberships SET role = 'owner' WHERE community_id = ? AND user_id = ?",
        ).run(communityId, nextOwner);
        this.db.prepare('UPDATE communities SET owner_id = ? WHERE id = ?')
          .run(nextOwner, communityId);
      }
      return 'left';
    });
    return leave();
  }

  async renameChannel(id: string, name: string): Promise<Channel | undefined> {
    const info = this.db.prepare('UPDATE channels SET name = ? WHERE id = ?').run(name, id);
    return info.changes > 0 ? this.findChannelById(id) : undefined;
  }

  async deleteChannel(id: string): Promise<boolean> {
    const remove = this.db.transaction((): boolean => {
      const exists = this.db.prepare('SELECT id FROM channels WHERE id = ?').get(id);
      if (!exists) return false;
      this.db.prepare('DELETE FROM messages WHERE channel_id = ?').run(id);
      this.db.prepare('DELETE FROM channels WHERE id = ?').run(id);
      return true;
    });
    return remove();
  }

  async findMessageById(id: string): Promise<ChatMessage | undefined> {
    const row = this.db.prepare(`${MESSAGE_SELECT} WHERE messages.id = ?`).get(id) as
      | MessageRow | undefined;
    return row ? toMessage(row) : undefined;
  }

  async updateMessage(
    id: string, body: string, editedAt: string,
  ): Promise<ChatMessage | undefined> {
    const info = this.db.prepare(
      'UPDATE messages SET body = ?, edited_at = ? WHERE id = ?',
    ).run(body, editedAt, id);
    return info.changes > 0 ? this.findMessageById(id) : undefined;
  }

  async deleteMessage(id: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM messages WHERE id = ?').run(id).changes > 0;
  }

  async listInvites(communityId: string, nowIso: string): Promise<InviteStatus[]> {
    const rows = this.db.prepare(
      'SELECT * FROM invites WHERE community_id = ? ORDER BY created_at DESC',
    ).all(communityId) as InviteRow[];
    return rows.map((row) => ({
      id: row.id,
      communityId: row.community_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      active: row.expires_at > nowIso,
    }));
  }

  async deleteInvite(communityId: string, inviteId: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM invites WHERE community_id = ? AND id = ?')
      .run(communityId, inviteId).changes > 0;
  }

  async updateDisplayName(userId: string, displayName: string): Promise<User | undefined> {
    const info = this.db.prepare('UPDATE users SET display_name = ? WHERE id = ?')
      .run(displayName, userId);
    return info.changes > 0 ? this.findUserById(userId) : undefined;
  }

  async findStoredUserById(id: string): Promise<StoredUser | undefined> {
    const row = this.db.prepare(`${USER_SELECT} WHERE users.id = ?`).get(id) as
      | UserRow | undefined;
    return row ? { ...toUser(row), passwordHash: row.password_hash } : undefined;
  }

  async changePassword(
    userId: string, passwordHash: string, keepTokenHash: string,
  ): Promise<boolean> {
    const change = this.db.transaction((): boolean => {
      const info = this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
        .run(passwordHash, userId);
      if (info.changes === 0) return false;
      // Every other device is signed out; the session that proved the
      // current password stays alive so the user is not kicked mid-flow.
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
        .run(userId, keepTokenHash);
      return true;
    });
    return change();
  }

  async createInvite(input: StoredInvite): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO invites (id, community_id, code_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.communityId, input.codeHash, input.expiresAt, input.createdAt);
  }

  async findInviteByCodeHash(codeHash: string): Promise<StoredInvite | undefined> {
    const row = this.db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(codeHash) as
      | InviteRow
      | undefined;
    return row
      ? {
          id: row.id,
          communityId: row.community_id,
          codeHash: row.code_hash,
          expiresAt: row.expires_at,
          createdAt: row.created_at,
        }
      : undefined;
  }

  async counts(): Promise<{ users: number; communities: number; channels: number }> {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM users) AS users,
           (SELECT COUNT(*) FROM communities) AS communities,
           (SELECT COUNT(*) FROM channels) AS channels`,
      )
      .get() as { users: number; communities: number; channels: number };
    return row;
  }

  async listUsers(): Promise<User[]> {
    const rows = this.db
      .prepare(`${USER_SELECT} ORDER BY users.created_at ASC, users.username ASC`)
      .all() as UserRow[];
    return rows.map(toUser);
  }

  async setUserRole(
    userId: string,
    role: User['role'],
  ): Promise<User | 'not_found' | 'last_admin'> {
    const update = this.db.transaction((): User | 'not_found' | 'last_admin' => {
      const row = this.db.prepare(`${USER_SELECT} WHERE users.id = ?`).get(userId) as
        | UserRow
        | undefined;
      if (!row) return 'not_found';
      if (row.role === 'admin' && role === 'user') {
        const admins = this.db
          .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")
          .get() as { count: number };
        if (admins.count <= 1) return 'last_admin';
      }
      this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
      return { ...toUser(row), role };
    });
    return update();
  }

  async setAvatar(input: Parameters<Repository['setAvatar']>[0]): Promise<User | undefined> {
    const update = this.db.transaction((): User | undefined => {
      const exists = this.db.prepare('SELECT id FROM users WHERE id = ?').get(input.userId);
      if (!exists) return undefined;
      this.db
        .prepare('UPDATE users SET avatar_version = avatar_version + 1 WHERE id = ?')
        .run(input.userId);
      const { avatar_version: version } = this.db
        .prepare('SELECT avatar_version FROM users WHERE id = ?')
        .get(input.userId) as { avatar_version: number };
      this.db
        .prepare(
          `INSERT INTO avatars (user_id, content_type, data, byte_size, etag, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             content_type = excluded.content_type,
             data = excluded.data,
             byte_size = excluded.byte_size,
             etag = excluded.etag,
             version = excluded.version,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.userId,
          input.contentType,
          input.data,
          input.data.length,
          input.etag,
          version,
          input.updatedAt,
        );
      const row = this.db.prepare(`${USER_SELECT} WHERE users.id = ?`).get(input.userId) as UserRow;
      return toUser(row);
    });
    return update();
  }

  async deleteAvatar(userId: string): Promise<User | undefined> {
    const update = this.db.transaction((): User | undefined => {
      const exists = this.db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
      if (!exists) return undefined;
      const removed = this.db.prepare('DELETE FROM avatars WHERE user_id = ?').run(userId);
      if (removed.changes > 0) {
        // Bump the revision so clients drop any cached copy of the old image.
        this.db
          .prepare('UPDATE users SET avatar_version = avatar_version + 1 WHERE id = ?')
          .run(userId);
      }
      const row = this.db.prepare(`${USER_SELECT} WHERE users.id = ?`).get(userId) as UserRow;
      return toUser(row);
    });
    return update();
  }

  async getAvatar(userId: string): Promise<StoredAvatar | undefined> {
    const row = this.db.prepare('SELECT * FROM avatars WHERE user_id = ?').get(userId) as
      | AvatarRow
      | undefined;
    return row
      ? {
          userId: row.user_id,
          contentType: row.content_type,
          data: row.data,
          byteSize: row.byte_size,
          etag: row.etag,
          version: row.version,
          updatedAt: row.updated_at,
        }
      : undefined;
  }
}
