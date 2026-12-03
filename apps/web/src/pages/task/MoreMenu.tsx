import type { TaskDetail } from '../../api';
import { I } from '../../components/icons';
import { subtaskOf } from '../../components/NewTask';
import { RowMenu } from '../../components/RowMenu';
import { useShell } from '../../components/Shell';
import type { TaskCommands } from '../../components/TaskCommands';
import { MenuItem, MenuSep } from '../../ui';

export function MoreMenu({ task, commands }: { task: TaskDetail; commands: TaskCommands }) {
  const shell = useShell();
  return (
    <RowMenu label="More actions" title="More actions" className="icon-btn">
      {(close) => (
        <>
          {task.status !== 'done'
            ? <MenuItem icon={I.check} label="Mark done" onSelect={() => { close(); void commands.save({ status: 'done' }, 'Marked done'); }} />
            : <MenuItem icon={I.repeat} label="Reopen" onSelect={() => { close(); void commands.save({ status: 'todo' }, 'Reopened'); }} />}
          <MenuItem icon={I.plus} label="Add sub-task" kbd="newTask" onSelect={() => { close(); shell.newTask(subtaskOf(task)); }} />
          <MenuItem icon={I.inbox} label={task.archived ? 'Restore from archive' : 'Archive'} kbd="archive" onSelect={() => { close(); void commands.archive(); }} />
          {commands.canDelete && (
            <>
              <MenuSep />
              <MenuItem icon={I.x} label="Delete task…" kbd="delete" danger onSelect={() => { close(); void commands.remove(); }} />
            </>
          )}
        </>
      )}
    </RowMenu>
  );
}
