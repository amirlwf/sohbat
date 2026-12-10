/** Accepts a bare invite code or a pasted link containing one. */
export function parseInviteCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/invites?\/([A-Za-z0-9_-]+)/);
  if (match) return match[1];
  return trimmed.split(/\s+/)[0];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '؟';
  return parts.slice(0, 2).map((part) => part[0]).join('');
}
