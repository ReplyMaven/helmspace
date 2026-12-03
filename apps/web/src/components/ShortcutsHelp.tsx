import { Fragment } from 'react';
import { SHORTCUTS, type ShortcutName } from '../shortcuts';
import { Caption, Dialog, Kbd } from '../ui';

/** Two columns that end level: what works anywhere and how to get around, then what acts on a task. */
const COLUMNS: { title: string; keys: ShortcutName[] }[][] = [
  [
    { title: 'Anywhere', keys: ['newTask', 'search', 'settings', 'help'] },
    { title: 'Moving around', keys: ['down', 'up', 'open', 'back'] },
    { title: 'Writing', keys: ['comment', 'send'] },
  ],
  [
    { title: 'On a task, in a list or open', keys: ['status', 'priority', 'assign', 'assignMe', 'labels', 'project', 'due', 'archive', 'delete'] },
    { title: 'In a status or priority menu', keys: ['pickStatus', 'pickPriority'] },
  ],
];

/** Every shortcut on one sheet. The task keys work on the focused row of a list and on an open task alike. */
export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <Dialog onClose={onClose} label="Keyboard shortcuts" width={640} className="ks">
      <Dialog.Head title="Keyboard shortcuts" focusClose />
      <div className="ks-grid">
        {COLUMNS.map((col, c) => (
          <div key={c} className="ks-col">
            {col.map((s) => (
              <section key={s.title} aria-label={s.title}>
                <Caption as="h3">{s.title}</Caption>
                <dl>
                  {s.keys.map((k) => (
                    <div key={k} className="ks-row">
                      <dt>{SHORTCUTS[k].label}</dt>
                      <dd>
                        {/* The key caps are drawn for the eye; the keys are read as words. */}
                        <span className="sr">{SHORTCUTS[k].keys.join(' or ')}</span>
                        {SHORTCUTS[k].keys.map((key, i) => <Fragment key={key}>{i > 0 && <span className="ks-or" aria-hidden="true">or</span>}<Kbd keys={key} /></Fragment>)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
