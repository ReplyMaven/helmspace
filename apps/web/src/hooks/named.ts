import { api, ApiError, wsPath } from '../api';
import { useWs } from '../data';
import { useWsAction } from './actions';

type NamedKind = 'projects' | 'labels';
type Named = { id: string; name: string; archived_at: number | null };

/** Saves a project or label change. A clash with an existing name points at the archived one when that is the clash. */
export function useNamedEdits(kind: NamedKind, rows: Named[]) {
  const { ws } = useWs();
  const { run: act } = useWsAction();
  const one = kind === 'projects' ? 'project' : 'label';
  /** What to say about a name clash; undefined for any other failure. */
  const clash = (e: unknown, name: string) => {
    if (!(e instanceof ApiError) || e.code !== 'conflict') return undefined;
    const hidden = rows.some((r) => r.archived_at && r.name.toLowerCase() === name.toLowerCase());
    return hidden ? `An archived ${one} is already named “${name}”. Restore it under Archived instead.` : `There is already a ${one} named “${name}”.`;
  };
  /** The change itself, for a hook that saves and reports on its own (an inline rename). */
  const save = (id: string, patch: Record<string, unknown>) => api.patch(wsPath(ws, `/${kind}/${id}`), patch);
  /** Saves and says how it went. Resolves true when it worked. */
  const run = (id: string, patch: Record<string, unknown>, ok?: string) =>
    act(() => save(id, patch), { ok, settle: true, key: id, error: (e) => clash(e, String(patch.name ?? '')) });
  return { one, clash, save, run };
}
