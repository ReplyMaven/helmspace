import { useRef, useState } from 'react';
import { api, wsPath } from '../../api';
import { ColorPicker, SWATCH } from '../../components/ColorPicker';
import { I } from '../../components/icons';
import { LabelDot } from '../../components/Labels';
import { useAllLabels, useWs } from '../../data';
import { useFocusLater, useNamedEdits, useOptimisticSave, useWsAction } from '../../hooks';
import { Button, PageTitle, useConfirm } from '../../ui';
import { AddNamed, NamedLists, NamedRow } from './ui';

export function Labels() {
  const { ws } = useWs();
  const labels = useAllLabels(ws);
  const { one, clash, save, run } = useNamedEdits('labels', labels.data ?? []);
  const [color, setColor] = useState<string>(SWATCH.Sky);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusLater = useFocusLater();
  const { run: act } = useWsAction();
  const [confirm, confirmDialog] = useConfirm();
  const remove = async (l: { id: string; name: string }) => {
    const sure = await confirm({
      title: `Delete ${l.name}?`, action: 'Delete label',
      body: 'It comes off every task that has it, and this cannot be undone. To keep it on its tasks and only stop offering it, archive it instead.',
    });
    if (sure) void act(() => api.del(wsPath(ws, `/labels/${l.id}`)), { ok: `Deleted ${l.name}`, settle: true, key: l.id });
  };
  return (
    <>
      <PageTitle>Labels</PageTitle>
      <NamedLists title="Labels" kind="labels" query={labels} emptyGlyph={<LabelDot color="var(--text-5)" />}
        // Out of sight while its line is open (the line has its own Add label), but it keeps its place.
        action={<Button ref={addButton} variant="ghost" size="sm" icon={I.plus} style={adding ? { visibility: 'hidden' } : undefined} onClick={() => setAdding(true)}>Add label</Button>}
        adding={adding && (
          <AddNamed one={one} placeholder="linkedin" clash={clash}
            picker={() => <ColorPicker value={color} onChange={setColor} large />}
            onAdd={(name) => api.post(wsPath(ws, '/labels'), { name, color })}
            onClose={() => { setAdding(false); focusLater(addButton); }} />
        )}
        row={(l) => (
          <NamedRow key={l.id} row={l} clash={clash} save={(patch) => save(l.id, patch)}
            picker={<LabelColor name={l.name} color={l.color} save={(c) => save(l.id, { color: c })} />}
            onArchive={(archived) => void run(l.id, { archived }, archived ? `Archived ${l.name}` : `Restored ${l.name}`)}
            onDelete={() => void remove(l)} />
        )} />
      {confirmDialog}
    </>
  );
}

/** A label's colour, changed in place: the new one shows at once, and the old one comes back if the save fails. */
function LabelColor({ name, color, save }: { name: string; color: string; save: (c: string) => Promise<unknown> }) {
  const [value, set] = useOptimisticSave(color, save);
  return <ColorPicker value={value} onChange={set} name={name} />;
}
