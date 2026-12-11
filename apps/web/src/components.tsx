import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, deleteAvatar, fetchAvatarBlob, getApiUrl, uploadAvatar } from './api';
import { initials } from './lib/invite';
import {
  PERMISSION_LABELS, canDeleteMessage, clampCropOffset, mergeMessages, validateMessageBody,
} from './lib/features';
import type { MicSensitivity, MicSettings } from './lib/features';
import type {
  Channel, ChatMessage, Community, CommunityMember, InviteStatus, MemberPermissions, User,
} from './types';

export function SmallIcon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    x: <path d="M6 6l12 12M18 6L6 18" />,
    send: <path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" />,
    edit: <path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17zM13.5 6.5l3 3" />,
    trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
    dots: <><circle cx="12" cy="5" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="19" r="1.6" /></>,
  };
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function SheetModal({ title, onClose, children, wide = false }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="بستن"><SmallIcon name="x" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({ title, body, confirmLabel, onCancel, onConfirm }: {
  title: string; body: string; confirmLabel: string;
  onCancel: () => void; onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <SheetModal title={title} onClose={onCancel}>
      <p className="modal-text">{body}</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row-actions confirm-actions">
        <button type="button" className="btn btn-soft" onClick={onCancel} disabled={busy}>انصراف</button>
        <button
          type="button" className="btn btn-danger" disabled={busy}
          onClick={async () => {
            setBusy(true); setError('');
            try { await onConfirm(); } catch (err) {
              setError(err instanceof Error ? err.message : 'انجام نشد.');
              setBusy(false);
            }
          }}
        >
          {busy ? 'در حال انجام...' : confirmLabel}
        </button>
      </div>
    </SheetModal>
  );
}

/* ---------------- Avatar ---------------- */

const avatarCache = new Map<string, Promise<string | null>>();

export function Avatar({ userId, name, hasAvatar, avatarVersion, className = 'avatar' }: {
  userId: string; name: string; hasAvatar?: boolean; avatarVersion?: number; className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!hasAvatar) return;
    const key = `${getApiUrl()}|${userId}|${avatarVersion ?? 0}`;
    let promise = avatarCache.get(key);
    if (!promise) {
      promise = fetchAvatarBlob(userId, avatarVersion ?? 0).then((blob) =>
        blob ? URL.createObjectURL(blob) : null);
      avatarCache.set(key, promise);
    }
    let alive = true;
    void promise.then((url) => { if (alive) setSrc(url); });
    return () => { alive = false; };
  }, [userId, hasAvatar, avatarVersion]);
  if (src) return <img className={`${className} avatar-img`} src={src} alt="" aria-hidden="true" />;
  return <span className={className} aria-hidden="true">{initials(name)}</span>;
}

/* ---------------- Chat ---------------- */

export function ChatPanel({ channel, user, permissions }: {
  channel: Channel; user: User; permissions: MemberPermissions;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ChatMessage | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const channelId = channel.id;

  const scrollToEnd = useCallback(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(''); setMessages([]); setEditing(null); stickRef.current = true;
    api.messages(channelId, { limit: 50 })
      .then((data) => {
        if (!alive) return;
        setMessages(data.messages);
        setHasOlder(data.messages.length >= 50);
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : 'آوردن پیام‌ها انجام نشد.'))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [channelId]);

  // Live via the existing WebSocket (re-dispatched by App), polling as fallback.
  useEffect(() => {
    const onWs = (event: Event) => {
      const data = (event as CustomEvent<Record<string, unknown>>).detail;
      const payload = (data.payload && typeof data.payload === 'object' ? data.payload : data) as Record<string, unknown>;
      if (data.type === 'message.created' || data.type === 'message.updated') {
        const message = (payload.message ?? payload) as ChatMessage;
        if (message?.id && message.channelId === channelId) {
          setMessages((cur) => mergeMessages(cur, [message]));
        }
      } else if (data.type === 'message.deleted') {
        const id = (payload.messageId ?? payload.id) as string | undefined;
        const ch = payload.channelId as string | undefined;
        if (id && (!ch || ch === channelId)) {
          setMessages((cur) => cur.filter((m) => m.id !== id));
        }
      }
    };
    window.addEventListener('sohbat:ws', onWs);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setMessages((cur) => {
        const after = cur.length ? cur[cur.length - 1].seq : undefined;
        void api.messages(channelId, after !== undefined ? { after, limit: 50 } : { limit: 50 })
          .then((data) => {
            if (data.messages.length) setMessages((c) => mergeMessages(c, data.messages));
          })
          .catch(() => undefined);
        return cur;
      });
    }, 3000);
    return () => { window.removeEventListener('sohbat:ws', onWs); window.clearInterval(timer); };
  }, [channelId]);

  useEffect(() => { scrollToEnd(); }, [messages, scrollToEnd]);

  async function loadOlder() {
    if (!messages.length) return;
    try {
      const data = await api.messages(channelId, { before: messages[0].seq, limit: 50 });
      stickRef.current = false;
      setHasOlder(data.messages.length >= 50);
      setMessages((cur) => mergeMessages(cur, data.messages, 600));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'آوردن پیام‌های قدیمی‌تر انجام نشد.');
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = validateMessageBody(draft);
    if (invalid) { setError(invalid); return; }
    setSending(true); setError('');
    try {
      if (editing) {
        const data = await api.editMessage(channelId, editing.id, draft.trim());
        setMessages((cur) => mergeMessages(cur, [data.message]));
        setEditing(null);
      } else {
        const data = await api.sendMessage(channelId, draft.trim());
        stickRef.current = true;
        setMessages((cur) => mergeMessages(cur, [data.message]));
      }
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ارسال پیام انجام نشد.');
    } finally {
      setSending(false);
    }
  }

  const canSend = permissions.sendMessages || user.role === 'admin';

  return (
    <section className="chat" aria-label={`گفتگوی ${channel.name}`}>
      <div
        className="chat-list" ref={listRef}
        onScroll={() => {
          const el = listRef.current;
          if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
        }}
      >
        {hasOlder && !loading && (
          <button type="button" className="btn btn-soft chat-older" onClick={() => void loadOlder()}>
            پیام‌های قدیمی‌تر
          </button>
        )}
        {loading ? (
          <p className="state-text" aria-busy="true">در حال آوردن پیام‌ها...</p>
        ) : messages.length === 0 ? (
          <div className="stage-empty chat-empty">
            <h2>هنوز پیامی نیست</h2>
            <p>{canSend ? 'اولین پیام این کانال را تو بفرست.' : 'مجوز ارسال پیام نداری؛ پیام‌های بقیه را اینجا می‌بینی.'}</p>
          </div>
        ) : (
          messages.map((message) => {
            const mine = message.author.id === user.id;
            return (
              <article key={message.id} className={`chat-msg${mine ? ' is-mine' : ''}`}>
                <Avatar
                  userId={message.author.id} name={message.author.displayName}
                  hasAvatar={message.author.hasAvatar} avatarVersion={message.author.avatarVersion}
                />
                <div className="chat-bubble">
                  <header>
                    <strong>{message.author.displayName}{mine ? ' (تو)' : ''}</strong>
                    <time>{new Date(message.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}</time>
                    {message.editedAt && <small>ویرایش‌شده</small>}
                  </header>
                  <p>{message.body}</p>
                  {(mine || canDeleteMessage(user, message, permissions)) && (
                    <div className="chat-actions">
                      {mine && (
                        <button type="button" className="mini-btn" onClick={() => { setEditing(message); setDraft(message.body); }}>
                          <SmallIcon name="edit" /> ویرایش
                        </button>
                      )}
                      {canDeleteMessage(user, message, permissions) && (
                        <button type="button" className="mini-btn is-danger" onClick={() => setConfirmDelete(message)}>
                          <SmallIcon name="trash" /> حذف
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {editing && (
        <div className="chat-editing" role="status">
          <span>در حال ویرایش پیامت هستی.</span>
          <button type="button" className="mini-btn" onClick={() => { setEditing(null); setDraft(''); }}>انصراف</button>
        </div>
      )}
      {canSend ? (
        <form className="chat-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="chat-input">پیام</label>
          <input
            id="chat-input" value={draft} maxLength={2000}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`پیام در ${channel.name}...`} autoComplete="off"
          />
          <button type="submit" className="btn btn-primary" disabled={sending || !draft.trim()}>
            <SmallIcon name="send" /> {editing ? 'ذخیره' : 'ارسال'}
          </button>
        </form>
      ) : (
        <p className="management-note chat-readonly">فقط خواندنی — مجوز ارسال پیام در این جمع را نداری.</p>
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="حذف پیام"
          body="این پیام برای همه حذف می‌شود و برگشتی ندارد."
          confirmLabel="حذف کن"
          onCancel={() => setConfirmDelete(null)}
          onConfirm={async () => {
            await api.deleteMessage(channelId, confirmDelete.id);
            setMessages((cur) => cur.filter((m) => m.id !== confirmDelete.id));
            setConfirmDelete(null);
          }}
        />
      )}
    </section>
  );
}

/* ---------------- Community management ---------------- */

export function ManagementModal({ community, user, permissions, onClose, onChanged, onGone }: {
  community: Community; user: User; permissions: MemberPermissions;
  onClose: () => void; onChanged: () => void; onGone: () => void;
}) {
  const isAdmin = user.role === 'admin';
  const [name, setName] = useState(community.name);
  const [members, setMembers] = useState<CommunityMember[]>([]);
  const [invites, setInvites] = useState<InviteStatus[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState<{ title: string; body: string; label: string; run: () => Promise<void> } | null>(null);
  const [freshInvite, setFreshInvite] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api.members(community.id);
      setMembers(data.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'آوردن اعضا انجام نشد.');
    }
    if (isAdmin) {
      try {
        const data = await api.invites(community.id);
        setInvites(data.invites);
      } catch { /* invite list is admin-only; stay quiet */ }
    }
  }, [community.id, isAdmin]);

  useEffect(() => { void load(); }, [load]);

  async function run(key: string, action: () => Promise<void>, done = '') {
    setBusy(key); setError(''); setNotice('');
    try {
      await action();
      if (done) setNotice(done);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'انجام نشد.');
    } finally {
      setBusy('');
    }
  }

  return (
    <SheetModal title={`مدیریت ${community.name}`} onClose={onClose} wide>
      <div className="settings-stack manage-stack">
        {error && <p className="field-error" role="alert">{error}</p>}
        {notice && <p className="server-saved" role="status">{notice}</p>}

        {isAdmin && (
          <section aria-label="نام جمع">
            <strong>نام جمع</strong>
            <div className="inline-form">
              <label className="sr-only" htmlFor="community-name">نام جمع</label>
              <input id="community-name" value={name} onChange={(e) => setName(e.target.value)} />
              <button
                type="button" className="btn btn-soft"
                disabled={busy === 'rename' || !name.trim() || name.trim() === community.name}
                onClick={() => void run('rename', async () => {
                  await api.renameCommunity(community.id, name.trim());
                }, 'نام جمع عوض شد.')}
              >
                ذخیره نام
              </button>
            </div>
          </section>
        )}

        <section aria-label="اعضا و مجوزها">
          <strong>اعضا و مجوزها</strong>
          <p className="modal-text">
            {isAdmin
              ? 'مجوز هر عضو در همین جمع را روشن و خاموش کن؛ سرور همان لحظه اجراش می‌کند.'
              : 'مجوزهای تو در این جمع؛ تغییرشان با ادمین است.'}
          </p>
          {members.length === 0 ? (
            <p className="state-text">عضوی برای نمایش نیست.</p>
          ) : (
            <ul className="manage-members">
              {members.map((member) => {
                const targetAdmin = member.user.role === 'admin';
                return (
                  <li key={member.user.id}>
                    <div className="manage-member-head">
                      <Avatar userId={member.user.id} name={member.user.displayName}
                        hasAvatar={member.user.hasAvatar} avatarVersion={member.user.avatarVersion} />
                      <span className="member-meta">
                        <strong>
                          {member.user.displayName}
                          {member.user.id === user.id ? ' (تو)' : ''}
                          {targetAdmin ? ' · ادمین سرور' : member.membershipRole === 'owner' ? ' · مالک جمع' : ''}
                        </strong>
                        <small dir="ltr">@{member.user.username}</small>
                      </span>
                      {isAdmin && !targetAdmin && member.user.id !== user.id && (
                        <button
                          type="button" className="mini-btn is-danger"
                          onClick={() => setConfirm({
                            title: 'حذف عضو',
                            body: `${member.user.displayName} از این جمع حذف می‌شود و دسترسی‌اش به کانال‌ها و چت همان لحظه قطع می‌شود.`,
                            label: 'حذف عضو',
                            run: async () => {
                              await api.removeMember(community.id, member.user.id);
                              await load(); onChanged();
                            },
                          })}
                        >
                          حذف از جمع
                        </button>
                      )}
                    </div>
                    <div className="perm-grid">
                      {PERMISSION_LABELS.map(({ key, label, hint }) => {
                        const checked = targetAdmin ? true : member.permissions[key];
                        const editable = isAdmin && !targetAdmin;
                        return (
                          <label key={key} className={`perm-row${editable ? '' : ' is-locked'}`} title={hint}>
                            <span>{label}</span>
                            <input
                              type="checkbox" checked={checked} disabled={!editable || busy === member.user.id}
                              aria-label={`${label} برای ${member.user.displayName}`}
                              onChange={(e) => {
                                const next = { ...member.permissions, [key]: e.target.checked };
                                setMembers((cur) => cur.map((m) =>
                                  m.user.id === member.user.id ? { ...m, permissions: next } : m));
                                void run(member.user.id, async () => {
                                  const data = await api.setMemberPermissions(community.id, member.user.id, next);
                                  setMembers((cur) => cur.map((m) =>
                                    m.user.id === member.user.id ? { ...m, permissions: data.permissions } : m));
                                }).catch(() => undefined);
                                // run() already reports errors; reload truth on failure path
                                setTimeout(() => { void load(); }, 600);
                              }}
                            />
                            <span className="switch" aria-hidden="true" />
                          </label>
                        );
                      })}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {(isAdmin || permissions.createInvites) && (
          <section aria-label="دعوت‌ها">
            <strong>دعوت‌ها</strong>
            <div className="row-actions">
              <button
                type="button" className="btn btn-soft" disabled={busy === 'invite'}
                onClick={() => void run('invite', async () => {
                  const data = await api.createInvite(community.id);
                  setFreshInvite(data.invite.code);
                  await load();
                })}
              >
                ساخت کد دعوت تازه
              </button>
            </div>
            {freshInvite && (
              <div className="invite-code" dir="ltr">{freshInvite}</div>
            )}
            {isAdmin && (
              invites.length === 0 ? (
                <p className="state-text">دعوتی ثبت نشده است.</p>
              ) : (
                <ul className="invite-list">
                  {invites.map((invite) => (
                    <li key={invite.id}>
                      <span>
                        {invite.active ? 'فعال' : 'تمام‌شده'} · اعتبار تا{' '}
                        {new Date(invite.expiresAt).toLocaleString('fa-IR')}
                      </span>
                      {invite.active && (
                        <button
                          type="button" className="mini-btn is-danger"
                          onClick={() => setConfirm({
                            title: 'لغو دعوت',
                            body: 'این کد دعوت دیگر کار نمی‌کند.',
                            label: 'لغو کن',
                            run: async () => {
                              await api.revokeInvite(community.id, invite.id);
                              await load();
                            },
                          })}
                        >
                          لغو دعوت
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )
            )}
          </section>
        )}

        <section aria-label="خروج و حذف" className="danger-zone">
          <button
            type="button" className="btn btn-soft"
            onClick={() => setConfirm({
              title: 'ترک جمع',
              body: `از ${community.name} بیرون می‌روی و دیگر به کانال‌ها و چتش دسترسی نداری.`,
              label: 'ترک کن',
              run: async () => { await api.leaveCommunity(community.id); onGone(); },
            })}
          >
            ترک این جمع
          </button>
          {isAdmin && (
            <button
              type="button" className="btn btn-danger"
              onClick={() => setConfirm({
                title: 'حذف جمع',
                body: `${community.name} با همه کانال‌ها، پیام‌ها، اعضا و دعوت‌هایش برای همیشه حذف می‌شود. برگشتی ندارد.`,
                label: 'حذف جمع',
                run: async () => { await api.deleteCommunity(community.id); onGone(); },
              })}
            >
              حذف جمع
            </button>
          )}
        </section>
      </div>
      {confirm && (
        <ConfirmDialog
          title={confirm.title} body={confirm.body} confirmLabel={confirm.label}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { await confirm.run(); setConfirm(null); }}
        />
      )}
    </SheetModal>
  );
}

/* ---------------- Account + avatar ---------------- */

const FRAME = 280;

export function AccountSettings({ user, onUserChanged }: {
  user: User; onUserChanged: (user: User) => void;
}) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgSize, setImgSize] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; ox: number; oy: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (cropSrc) URL.revokeObjectURL(cropSrc); }, [cropSrc]);

  async function run(key: string, action: () => Promise<void>, done: string) {
    setBusy(key); setError(''); setNotice('');
    try { await action(); setNotice(done); }
    catch (err) { setError(err instanceof Error ? err.message : 'انجام نشد.'); }
    finally { setBusy(''); }
  }

  function pickFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setError('یک فایل عکس انتخاب کن.'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
      setZoom(1);
      const scale = Math.max(FRAME / img.naturalWidth, FRAME / img.naturalHeight);
      setOffset({
        x: (FRAME - img.naturalWidth * scale) / 2,
        y: (FRAME - img.naturalHeight * scale) / 2,
      });
      setCropSrc(url);
      setError('');
    };
    img.onerror = () => { URL.revokeObjectURL(url); setError('عکس خوانده نشد.'); };
    img.src = url;
  }

  async function uploadCropped() {
    const img = imgRef.current;
    if (!img) return;
    await run('avatar', async () => {
      const scale = Math.max(FRAME / imgSize.w, FRAME / imgSize.h) * zoom;
      const side = Math.min(512, Math.round(FRAME / scale));
      const canvas = document.createElement('canvas');
      canvas.width = side; canvas.height = side;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('مرورگر برش عکس را پشتیبانی نمی‌کند.');
      ctx.fillStyle = '#f3ead9';
      ctx.fillRect(0, 0, side, side);
      ctx.drawImage(
        img,
        -offset.x / scale, -offset.y / scale, FRAME / scale, FRAME / scale,
        0, 0, side, side,
      );
      // Compress in the browser until comfortably under the server limit.
      let blob: Blob | null = null;
      for (const quality of [0.85, 0.72, 0.6, 0.48, 0.36]) {
        blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= 150 * 1024) break;
      }
      if (!blob) throw new Error('فشرده‌سازی عکس انجام نشد.');
      const data = await uploadAvatar(blob);
      onUserChanged(data.user);
      setCropSrc(null);
    }, 'عکس پروفایل ذخیره شد.');
  }

  const displayScale = imgSize.w
    ? Math.max(FRAME / imgSize.w, FRAME / imgSize.h) * zoom
    : 1;

  return (
    <section aria-label="حساب من" className="account-settings">
      <strong>حساب من</strong>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="server-saved" role="status">{notice}</p>}

      <div className="avatar-row">
        <Avatar userId={user.id} name={user.displayName} hasAvatar={user.hasAvatar}
          avatarVersion={user.avatarVersion} className="avatar avatar-large" />
        <div className="row-actions">
          <button type="button" className="btn btn-soft" onClick={() => fileRef.current?.click()}>
            انتخاب عکس پروفایل
          </button>
          {user.hasAvatar && (
            <button
              type="button" className="btn btn-soft" disabled={busy === 'avatar'}
              onClick={() => void run('avatar', async () => {
                const data = await deleteAvatar();
                onUserChanged(data.user);
              }, 'عکس پروفایل حذف شد.')}
            >
              حذف عکس
            </button>
          )}
        </div>
        <input
          ref={fileRef} type="file" accept="image/*" className="sr-only"
          aria-label="انتخاب عکس پروفایل"
          onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }}
        />
      </div>
      <p className="modal-text">عکس داخل همین برنامه برش می‌خورد و فشرده می‌شود، بعد روی سروری که انتخاب کرده‌ای ذخیره می‌شود.</p>

      {cropSrc && (
        <div className="crop-box">
          <div
            className="crop-frame"
            style={{ width: FRAME, height: FRAME }}
            role="application"
            aria-label="قاب برش عکس؛ بکش تا بخش دلخواه انتخاب شود"
            onPointerDown={(e) => {
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              dragRef.current = { startX: e.clientX, startY: e.clientY, ox: offset.x, oy: offset.y };
            }}
            onPointerMove={(e) => {
              const drag = dragRef.current;
              if (!drag) return;
              setOffset(clampCropOffset(
                FRAME, imgSize.w, imgSize.h, zoom,
                drag.ox + (e.clientX - drag.startX),
                drag.oy + (e.clientY - drag.startY),
              ));
            }}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerCancel={() => { dragRef.current = null; }}
          >
            <img
              src={cropSrc} alt="" draggable={false}
              style={{
                width: imgSize.w * displayScale, height: imgSize.h * displayScale,
                transform: `translate(${offset.x}px, ${offset.y}px)`,
              }}
            />
            <span className="crop-circle" aria-hidden="true" />
          </div>
          <label className="field">
            <span>زوم</span>
            <input
              type="range" min={1} max={4} step={0.01} value={zoom}
              aria-label="زوم عکس"
              onChange={(e) => {
                const next = Number(e.target.value);
                setZoom(next);
                setOffset((cur) => clampCropOffset(FRAME, imgSize.w, imgSize.h, next, cur.x, cur.y));
              }}
            />
          </label>
          <div className="row-actions">
            <button type="button" className="btn btn-primary" disabled={busy === 'avatar'}
              onClick={() => void uploadCropped()}>
              {busy === 'avatar' ? 'در حال ذخیره...' : 'استفاده از این عکس'}
            </button>
            <button type="button" className="btn btn-soft" onClick={() => setCropSrc(null)}>انصراف</button>
          </div>
        </div>
      )}

      <div className="inline-form">
        <label className="field grow">
          <span>نام نمایشی</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <button
          type="button" className="btn btn-soft"
          disabled={busy === 'name' || !displayName.trim() || displayName.trim() === user.displayName}
          onClick={() => void run('name', async () => {
            const data = await api.updateDisplayName(displayName.trim());
            onUserChanged(data.user);
          }, 'نام نمایشی عوض شد.')}
        >
          ذخیره نام
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (newPassword.length < 6) { setError('رمز تازه باید دست‌کم ۶ حرف باشد.'); return; }
          void run('password', async () => {
            await api.changePassword(currentPassword, newPassword);
            setCurrentPassword(''); setNewPassword('');
          }, 'رمز عوض شد. بقیه دستگاه‌ها بیرون رفتند و همین دستگاه وارد ماند.');
        }}
      >
        <label className="field">
          <span>رمز فعلی</span>
          <input type="password" dir="ltr" autoComplete="current-password"
            value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </label>
        <label className="field">
          <span>رمز تازه</span>
          <input type="password" dir="ltr" autoComplete="new-password"
            value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-soft" disabled={busy === 'password' || !currentPassword || !newPassword}>
          تغییر رمز عبور
        </button>
      </form>
    </section>
  );
}

/* ---------------- Mic settings ---------------- */

export function MicSettingsUi({ settings, onChange }: {
  settings: MicSettings; onChange: (next: MicSettings) => void;
}) {
  const sensitivities: { value: MicSensitivity; label: string }[] = [
    { value: 'low', label: 'کم' },
    { value: 'medium', label: 'متوسط' },
    { value: 'high', label: 'زیاد' },
  ];
  return (
    <section aria-label="تنظیمات تماس">
      <strong>تماس و میکروفون</strong>
      <label className="perm-row">
        <span>حذف نویز</span>
        <input
          type="checkbox" checked={settings.noiseCancellation}
          aria-label="حذف نویز"
          onChange={(e) => onChange({ ...settings, noiseCancellation: e.target.checked })}
        />
        <span className="switch" aria-hidden="true" />
      </label>
      <div className="field">
        <span>حساسیت میکروفون</span>
        <div className="mode-switch" role="group" aria-label="حساسیت میکروفون">
          {sensitivities.map((item) => (
            <button
              key={item.value} type="button"
              className={settings.sensitivity === item.value ? 'is-active' : ''}
              aria-pressed={settings.sensitivity === item.value}
              onClick={() => onChange({ ...settings, sensitivity: item.value })}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <p className="modal-text">
        حساسیت زیاد صدای آرام را هم می‌گیرد. این تنظیم‌ها از تماس بعدی اعمال می‌شوند.
      </p>
    </section>
  );
}
