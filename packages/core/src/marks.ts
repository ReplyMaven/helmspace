/** Colours behind initials, for people and for workspaces without a logo. Picked from the id, so one never changes. */
export const MARK_COLORS = ['#E8E2D6', '#BFDBFE', '#BBF7D0', '#FBCFE8', '#FDE68A', '#DDD6FE', '#FED7AA', '#A5F3FC'];

export function markColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return MARK_COLORS[h % MARK_COLORS.length]!;
}

/** The first letter of a name, whole even when it is an emoji or an accented letter. */
export const firstLetter = (name: string) => (Array.from(name.trim())[0] ?? '?').toUpperCase();
