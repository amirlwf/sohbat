import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  Channel,
  ChannelType,
  Community,
  MembershipRole,
  StoredInvite,
  StoredUser,
  User,
} from './types.js';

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
  createInvite(input: StoredInvite): Promise<void>;
  findInviteByCodeHash(codeHash: string): Promise<StoredInvite | undefined>;
  counts(): Promise<{ users: number; communities: number; channels: number }>;
  listUsers(): Promise<User[]>;
  setUserRole(
    userId: string,
    role: User['role'],
  ): Promise<User | 'not_found' | 'last_admin'>;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: 'user' | 'admin';
  password_hash: string;
  created_at: string;
}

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
    `);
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
      };
    });
    return create();
  }

  async findUserByUsername(username: string): Promise<StoredUser | undefined> {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE')
      .get(username) as UserRow | undefined;
    return row ? { ...toUser(row), passwordHash: row.password_hash } : undefined;
  }

  async findUserById(id: string): Promise<User | undefined> {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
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
        `SELECT users.*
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
      return { ...input, memberCount: 1 };
    });
    return create();
  }

  async listCommunitiesForUser(userId: string): Promise<Community[]> {
    const rows = this.db
      .prepare(
        `SELECT communities.*, COUNT(all_members.user_id) AS member_count
         FROM communities
         JOIN memberships AS mine
           ON mine.community_id = communities.id AND mine.user_id = ?
         JOIN memberships AS all_members
           ON all_members.community_id = communities.id
         GROUP BY communities.id
         ORDER BY communities.created_at ASC`,
      )
      .all(userId) as CommunityRow[];
    return rows.map(toCommunity);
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
      .prepare('SELECT * FROM users ORDER BY created_at ASC, username ASC')
      .all() as UserRow[];
    return rows.map(toUser);
  }

  async setUserRole(
    userId: string,
    role: User['role'],
  ): Promise<User | 'not_found' | 'last_admin'> {
    const update = this.db.transaction((): User | 'not_found' | 'last_admin' => {
      const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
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
}
