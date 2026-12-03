import { useState } from 'react';
import { api, wsPath } from '../../api';
import { ColorPicker, SWATCHES } from '../../components/ColorPicker';
import { LabelDot } from '../../components/Labels';
import { useAllLabels, useWs } from '../../data';
import { useOptimisticSave } from '../../hooks';
import { PageTitle } from '../../ui';
import { AddNamed, NamedLists, NamedRow, useNamedEdits } from './ui';

export function Labels() {
  const { ws } = useWs();
  const labels = useAllLabels(ws);
  const { one, clash, save, run } = useNamedEdits('labels', labels.data ?? []);
  const [color, setColor] = useState(SWATCHES[0]!);
  return (
    <>
      <PageTitle>Labels</PageTitle>
      <AddNamed one={one} placeholder="linkedin" clash={clash}
        picker={() => <ColorPicker value={color} onChange={setColor} large />}
        onAdd={(name) => api.post(wsPath(ws, '/labels'), { name, color })} />
      <NamedLists title="Labels" kind="labels" query={labels} emptyGlyph={<LabelDot color="var(--text-5)" />}
        row={(l) => (
          <NamedRow key={l.id} row={l} clash={clash} save={(patch) => save(l.id, patch)}
            picker={<LabelColor name={l.name} color={l.color} save={(c) => save(l.id, { color: c })} />}
            onArchive={(archived) => void run(l.id, { archived }, archived ? `Archived ${l.name}` : `Restored ${l.name}`)} />
        )} />
    </>
  );
}

/** A label's colour, changed in place: the new one shows at once, and the old one comes back if the save fails. */
function LabelColor({ name, color, save }: { name: string; color: string; save: (c: string) => Promise<unknown> }) {
  const [value, set] = useOptimisticSave(color, save);
  return <ColorPicker value={value} onChange={set} name={name} />;
}
