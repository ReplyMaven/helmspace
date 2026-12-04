/**
 * The MCP server's tools as the landing page lists them, grouped by what they are for. test/landing.test.ts checks this
 * against packages/mcp, so a tool added there fails the test until it is listed here.
 */
export const TOOL_GROUPS: { name: string; tools: string[] }[] = [
  {
    name: 'Tasks',
    tools: ['get_my_work', 'list_tasks', 'get_task', 'search_tasks', 'create_task', 'update_task', 'create_subtask', 'start_task',
      'complete_task', 'archive_task', 'assign_task', 'unassign_task', 'set_criterion', 'request_review', 'set_task_access', 'share_task',
      'unshare_task', 'unlink_github'],
  },
  { name: 'Conversation', tools: ['add_comment', 'edit_comment', 'delete_comment', 'list_activity', 'get_updates', 'mark_read'] },
  { name: 'Files', tools: ['attach_file', 'attach_from_url', 'request_upload', 'upload_chunk', 'finalize_upload', 'get_attachment'] },
  {
    name: 'Workspace',
    tools: ['list_actors', 'list_projects', 'get_project', 'create_project', 'update_project', 'add_project_members', 'remove_project_member',
      'list_labels', 'create_label', 'update_label'],
  },
  { name: 'Routines', tools: ['list_schedules', 'create_schedule', 'update_schedule', 'delete_schedule', 'run_schedule'] },
];

export const TOOL_COUNT = TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0);

export const EVENTS = ['task.assigned', 'task.mentioned', 'task.commented', 'review.answered'];
