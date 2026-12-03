import { useQueryClient } from '@tanstack/react-query';
import { firstLetter, markColor } from '@helmspace/core/marks';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, wsPath } from '../api';
import { keys } from '../data';
import { useAsyncForm } from '../hooks';
import { squareImage } from '../images';
import { errorMessage, prefixFor } from '../lib';
import { toast } from '../toast';
import { ErrorText, Field, FormDialog, TextInput } from '../ui';
import { ImagePick } from './ImagePick';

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

/** What is wrong with a task prefix, as the server's rule has it, or nothing. */
export const prefixProblem = (prefix: string) => (prefix.length < 2 ? 'The task prefix needs 2 to 6 letters.' : undefined);

/** A workspace's task prefix: up to 6 capital letters, in a short field. Whatever else is typed is dropped. */
export function PrefixField({ value, onChange, hint, placeholder, disabled, invalid }: {
  value: string; onChange: (prefix: string) => void; hint: ReactNode; placeholder?: string; disabled?: boolean; invalid?: boolean;
}) {
  return (
    <Field label="Task prefix" hint={hint}>
      {(w) => (
        <TextInput {...w} mono className="prefix-input" maxLength={6} autoComplete="off" value={value} placeholder={placeholder} disabled={disabled} invalid={invalid}
          onChange={(e) => onChange(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))} />
      )}
    </Field>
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
  const prefix = keyEdited ? key : name.trim() ? prefixFor(name) : '';
  useEffect(() => () => { if (logo) URL.revokeObjectURL(logo.preview); }, [logo]);

  const form = useAsyncForm(async () => {
    const { slug } = await api.post<{ slug: string }>('/api/workspaces', { name: name.trim(), key: prefix });
    if (logo) {
      await squareImage(logo.file).then((blob) => api.put(wsPath(slug, '/logo'), blob))
        .catch((e) => toast(errorMessage(e, 'The workspace is ready, but its logo didn’t upload. Add it in Settings.')));
    }
    await qc.invalidateQueries({ queryKey: keys.me });
    return slug;
  }, {
    fallback: 'Could not create the workspace',
    onDone: (slug) => { onClose(); navigate(`/w/${slug}/tasks`); },
  });
  // ⌘↵ submits even while the button is disabled, so the rules are checked here too.
  const onSubmit = (e?: FormEvent) => {
    e?.preventDefault();
    const why = !name.trim() ? 'Name the workspace.' : prefixProblem(prefix);
    if (why) return form.setError(why);
    void form.submit();
  };

  return (
    <FormDialog title="New workspace" width={480} onClose={onClose} form={{ busy: form.busy, onSubmit }}
      canSubmit={!!name.trim()} submitLabel="Create workspace" busyLabel="Creating…" dirty={!!name.trim() || (keyEdited && !!key) || !!logo}>
      <ImagePick what="logo" has={!!logo} onPick={(file) => setLogo({ file, preview: URL.createObjectURL(file) })} onRemove={() => setLogo(null)}
        image={<WorkspaceMark ws={{ slug: slugOf(name), name: name.trim() || '?', logoUrl: logo?.preview ?? null }} size={56} />} />
      <Field label="Name">
        {(w) => (
          <TextInput {...w} maxLength={100} autoComplete="organization" data-autofocus value={name}
            onChange={(e) => { setName(e.target.value); form.clearError(); }} />
        )}
      </Field>
      <PrefixField value={prefix} hint={`Tasks are numbered ${prefix || 'ABC'}-1, ${prefix || 'ABC'}-2…`}
        onChange={(v) => { setKeyEdited(true); setKey(v); form.clearError(); }} />
      {form.error && <ErrorText>{form.error}</ErrorText>}
    </FormDialog>
  );
}
