import { useQueryClient } from '@tanstack/react-query';
import { firstLetter, markColor } from '@helmspace/core/marks';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath } from '../api';
import { keys } from '../data';
import { squareImage } from '../images';
import { errorMessage, prefixFor } from '../lib';
import { toast } from '../toast';
import { ImagePick } from './ImagePick';
import { DialogHead, Modal } from '../ui/Popover';

/**
 * A workspace's logo, or its first letter on its colour: in the sidebar, the switcher and wherever you pick one. The
 * colour comes from its web address, which a rename keeps and which the create form already knows.
 */
export function WorkspaceMark({ ws, size = 20 }: { ws: { slug: string; name: string; logoUrl: string | null }; size?: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  const logo = ws.logoUrl && ws.logoUrl !== failed ? ws.logoUrl : null;
  const radius = Math.round(size / 4);
  return (
    <span className="ws-mark" aria-hidden="true"
      style={{ width: size, height: size, borderRadius: radius, background: logo ? 'var(--bg-avatar)' : markColor(ws.slug), fontSize: Math.round(size * 0.5) }}>
      {logo ? <img src={logo} alt="" draggable={false} decoding="async" onError={() => setFailed(logo)} /> : firstLetter(ws.name)}
    </span>
  );
}

/** The web address a name gets (the server's rule); a taken one gets "-2", which only shifts the colour. */
const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace';


/**
 * Starts a workspace you own: its name, its task prefix and, if you like, a logo. Opens on its task list. The logo
 * goes up once the workspace exists; if that fails, the workspace is still there and the logo can be set in Settings.
 */
export function CreateWorkspaceDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [logo, setLogo] = useState<{ file: File; preview: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const prefix = keyEdited ? key : name.trim() ? prefixFor(name) : '';
  useEffect(() => () => { if (logo) URL.revokeObjectURL(logo.preview); }, [logo]);

  const submit = async () => {
    if (!name.trim()) return setError('Name the workspace.');
    if (prefix.length < 2) return setError('The task prefix needs 2 to 6 letters.');
    setBusy(true);
    setError('');
    try {
      const { slug } = await api.post<{ slug: string }>('/api/workspaces', { name: name.trim(), key: prefix });
      if (logo) {
        await squareImage(logo.file).then((blob) => api.put(wsPath(slug, '/logo'), blob))
          .catch((e) => toast(errorMessage(e, 'The workspace is ready, but its logo didn’t upload. Add it in Settings.')));
      }
      await qc.invalidateQueries({ queryKey: keys.me });
      onClose();
      navigate(`/w/${slug}/tasks`);
    } catch (e) {
      setError(errorMessage(e, 'Could not create the workspace'));
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} label="New workspace" width={480} guardBackdrop={!!name.trim()}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <DialogHead title="New workspace" onClose={onClose} />
        <div className="dlg-body">
          <ImagePick what="logo" has={!!logo} onPick={(file) => setLogo({ file, preview: URL.createObjectURL(file) })} onRemove={() => setLogo(null)}
            image={logo
              ? <span className="ws-mark" aria-hidden="true" style={{ width: 56, height: 56, borderRadius: 14 }}><img src={logo.preview} alt="" /></span>
              : <WorkspaceMark ws={{ slug: slugOf(name), name: name.trim() || '?', logoUrl: null }} size={56} />} />
          <div className="s-field">
            <label className="s-label" htmlFor="nw-name">Name</label>
            <input id="nw-name" className="s-input" maxLength={100} autoComplete="organization" data-autofocus value={name}
              onChange={(e) => { setName(e.target.value); setError(''); }} />
          </div>
          <div className="s-field">
            <label className="s-label" htmlFor="nw-key">Task prefix</label>
            <input id="nw-key" className="s-input mono" maxLength={6} value={prefix} aria-describedby="nw-key-note" style={{ width: 120, flex: 'none' }}
              onChange={(e) => { setKeyEdited(true); setKey(e.target.value.toUpperCase().replace(/[^A-Z]/g, '')); setError(''); }} />
            <span id="nw-key-note" className="s-note">Tasks are numbered {prefix || 'ABC'}-1, {prefix || 'ABC'}-2…</span>
          </div>
          {error && <p className="error-text" role="alert">{error}</p>}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create workspace'}</button>
        </div>
      </form>
    </Modal>
  );
}
