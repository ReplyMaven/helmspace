import { useState } from 'react';
import { api, wsPath } from '../../api';
import { ColorPicker, SWATCHES } from '../../components/ColorPicker';
import { useAllLabels, useWs, useWsMutation } from '../../data';
import { AddNamed, NamedLists, NamedRow, Title, useNamedEdits, useSettle } from './ui';

export function Labels() {
  const { ws } = useWs();
  const labels = useAllLabels(ws);
  const settle = useSettle();
  const { one, clash, run } = useNamedEdits('labels', labels.data ?? []);
  const [color, setColor] = useState(SWATCHES[0]!);
  const create = useWsMutation(ws, (body: { name: string; color: string }) => api.post(wsPath(ws, '/labels'), body));
  return (
    <>
      <Title title="Labels" />
      <AddNamed one={one} placeholder="linkedin" clash={clash}
        picker={() => <ColorPicker value={color} onChange={setColor} large />}
        onAdd={(name) => create.mutateAsync({ name, color }).then(() => void settle())} />
      <NamedLists title="Labels" kind="labels" query={labels} emptyGlyph={<span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--text-5)' }} />}
        row={(l) => (
          <NamedRow key={l.id} row={l}
            picker={<ColorPicker value={l.color} onChange={(c) => void run(l.id, { color: c })} name={l.name} />}
            onRename={(v) => run(l.id, { name: v }, `Renamed to ${v}`)}
            onArchive={(archived) => void run(l.id, { archived }, archived ? `Archived ${l.name}` : `Restored ${l.name}`)} />
        )} />
    </>
  );
}
