import type { TaskDetail } from '../../api';
import { I, Icon } from '../../components/icons';
import { subtaskOf } from '../../components/NewTask';
import { RowMenu } from '../../components/RowMenu';
import { useShell } from '../../components/Shell';
import type { TaskCommands } from '../../components/TaskCommands';
import { SHORTCUTS } from '../../shortcuts';

export function MoreMenu({ task, commands }: { task: TaskDetail; commands: TaskCommands }) {
  const shell = useShell();
  return (
    <RowMenu label="More actions" title="More actions" className="icon-btn">
      {(close) => (
        <>
          {task.status !== 'done'
            ? <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void commands.save({ status: 'done' }, 'Marked done'); }}>
                <Icon d={I.check} size={14} color="var(--text-3)" />Mark done
              </button>
            : <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void commands.save({ status: 'todo' }, 'Reopened'); }}>
                <Icon d={I.repeat} size={14} color="var(--text-3)" />Reopen
              </button>}
          <button type="button" role="menuitem" className="menu-item" aria-keyshortcuts="C" onClick={() => { close(); shell.newTask(subtaskOf(task)); }}>
            <Icon d={I.plus} size={14} color="var(--text-3)" /><span className="grow">Add sub-task</span><kbd>{SHORTCUTS.newTask.keys[0]}</kbd>
          </button>
          <button type="button" role="menuitem" className="menu-item" aria-keyshortcuts="E" onClick={() => { close(); void commands.archive(); }}>
            <Icon d={I.inbox} size={14} color="var(--text-3)" /><span className="grow">{task.archived ? 'Restore from archive' : 'Archive'}</span><kbd>{SHORTCUTS.archive.keys[0]}</kbd>
          </button>
          {commands.canDelete && (
            <>
              <span className="menu-sep" />
              <button type="button" role="menuitem" className="menu-item danger" onClick={() => { close(); void commands.remove(); }}>
                <Icon d={I.x} size={14} /><span className="grow">Delete task…</span><kbd>{SHORTCUTS.delete.keys[0]}</kbd>
              </button>
            </>
          )}
        </>
      )}
    </RowMenu>
  );
}
