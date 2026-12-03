import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Helmet } from 'react-helmet-async';
import { useParams } from 'react-router-dom';
import { api, ApiError, type ActorRef, type Attachment, type PublicActor, type PublicFile, type PublicTask, type PublicTaskRef } from '../api';
import { attachedLine, CommentText, filesOnlyBody, ThreadLine, ThreadRow } from '../components/Activity';
import { AttachmentGroup, isImage, isPdf } from '../components/Attachments';
import { Avatar, FaceStack } from '../components/Avatar';
import { BriefView } from '../components/BriefEditor';
import { CriteriaList, CriterionRow } from '../components/Criteria';
import { BrandMark, HandIcon, I, Icon, PriorityIcon, StatusIcon } from '../components/icons';
import { LabelPill } from '../components/Labels';
import { WorkspaceMark } from '../components/Workspace';
import { useMe } from '../data';
import { useQueryView } from '../hooks';
import { assigneeUnits, fullTime, priorityMeta, shortDate, statusLabel, when } from '../lib';
import { Chip, Crumbs, LinkButton, PageError, Section } from '../ui';
import { AsideSection, AssigneeRow, FileRow, Prop, PropValue, SubtasksSection, TaskAside, TaskLayout, TaskRefRow, TaskRefs, TaskSkeleton } from './task/parts';

/**
 * A task someone shared with a public link (/s/<token>), and its sub-tasks (/s/<token>/<ref>): the task page as a person
 * sees it, read-only and with no sign-in. It draws the task page's own pieces with nothing to change them, and nothing
 * on it leads into the workspace.
 */
export function SharedTaskPage() {
  const { token = '', ref } = useParams();
  const q = useQuery({
    queryKey: ['share', token, ref ?? null],
    queryFn: () => api.get<PublicTask>(`/api/share/${encodeURIComponent(token)}${ref ? `/${encodeURIComponent(ref)}` : ''}`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    staleTime: 60_000,
  });
  const view = useQueryView(q, () => false);
  const t = q.data?.task;
  // A teammate who opens the public link can go to the task in Helmspace itself.
  const me = useMe();
  const member = q.data && me.data?.workspaces.some((w) => w.slug === q.data.workspace.slug);
  const gone = q.error instanceof ApiError && q.error.status === 404;

  return (
    <div className="sh-page">
      {/* Shared pages stay out of search engines (the server also says so in X-Robots-Tag). */}
      <Helmet>
        <title>{t ? `${t.ref} ${t.title}` : 'Shared task'}</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <header className="topbar sh-top">
        {q.data ? (
          <Crumbs items={[
            { label: q.data.workspace.name, icon: <WorkspaceMark ws={q.data.workspace} size={20} /> },
            ...(t ? [{ label: t.ref, mono: true }] : []),
          ]} />
        ) : <span />}
        <span className="spacer" />
        {member && t
          ? <LinkButton size="sm" href={`/w/${q.data!.workspace.slug}/t/${t.ref}`} sameTab>Open in Helmspace</LinkButton>
          : <Chip size="sm" round><Icon d={I.globe} size={12} sw={1.5} />View only</Chip>}
      </header>
      {view === 'error' && (
        <PageError title={gone ? 'This link doesn’t open' : 'This task could not be loaded'}
          text={gone ? 'It may have been turned off, or the task was deleted. Ask whoever sent it for a new one.' : q.error?.message} />
      )}
      {view !== 'error' && (q.data ? <SharedBody data={q.data} token={token} /> : <TaskSkeleton />)}
      <footer className="sh-foot">
        <a href="/" className="sh-brand"><BrandMark size={16} /><span>Shared from Helmspace</span></a>
      </footer>
    </div>
  );
}

/** Files as the app's attachment views take them. Nobody is named as their uploader on a shared page. */
const asAttachments = (files: PublicFile[]): Attachment[] =>
  files.map((f) => ({ ...f, uploadedBy: null, createdAt: 0, commentId: null }));

const asRef = (a: PublicActor): ActorRef => ({ id: a.id, name: a.name, kind: a.kind, ...(a.app ? { app: a.app } : {}), ...(a.avatarUrl !== undefined ? { avatarUrl: a.avatarUrl } : {}) });

const asRefTask = (r: PublicTaskRef) => ({ ...r, assignees: r.assignees.map(asRef) });

function SharedBody({ data, token }: { data: PublicTask; token: string }) {
  const { task, messages, root } = data;
  const people = useMemo(() => {
    const all = [...data.people, ...task.assignees, ...messages.flatMap((m) => (m.author ? [m.author] : []))];
    return new Map(all.map((a) => [a.id, asRef(a)]));
  }, [data, task, messages]);
  const link = (r: string) => (r === root.ref ? `/s/${token}` : `/s/${token}/${r}`);
  // Who has a linked task: there is no workspace here to look them up in, only the people this page names.
  const faces = (a: ActorRef[]) => <FaceStack actors={a} all={people} max={2} />;
  const assignees = task.assignees.map(asRef);
  const units = assigneeUnits(assignees, people);
  const files = asAttachments(task.files);
  return (
    <TaskLayout main="main" aside={
      <TaskAside>
        <AsideSection title="Properties">
          <Prop label="Status"><PropValue><StatusIcon status={task.status} assignees={assignees} />{statusLabel(task.status, assignees)}</PropValue></Prop>
          {task.priority > 0 && <Prop label="Priority"><PropValue><PriorityIcon priority={task.priority} />{priorityMeta(task.priority).label}</PropValue></Prop>}
          {task.dueDate && <Prop label="Due"><PropValue>{shortDate(task.dueDate)}</PropValue></Prop>}
          {task.completedAt && task.status === 'done' && <Prop label="Done"><PropValue title={fullTime(task.completedAt)}>{when(task.completedAt)}</PropValue></Prop>}
          {task.labels.length > 0 && <Prop label="Labels"><PropValue wrap>{task.labels.map((l) => <LabelPill key={l.name} name={l.name} color={l.color} />)}</PropValue></Prop>}
        </AsideSection>
        {units.length > 0 && (
          <AsideSection title="Assignees">
            {units.map((u) => <AssigneeRow key={u.key} unit={u} note={u.person ? null : { text: 'Agent' }} />)}
          </AsideSection>
        )}
        {files.length > 0 && (
          <AsideSection title="Files">
            {files.map((f) => <FileRow key={f.id} file={f} />)}
          </AsideSection>
        )}
      </TaskAside>
    }>
      <div className="td-intro">
        <h1 className="doc-title page td-title">{task.title}</h1>
        {task.description.trim() && <BriefView text={task.description} actors={people} />}
        {task.criteria.length > 0 && (
          <div className="td-criteria read-only">
            <CriteriaList id="sh-criteria" met={task.criteria.filter((c) => c.met).length} total={task.criteria.length}>
              {task.criteria.map((c, i) => <CriterionRow key={i} text={c.text} met={c.met} />)}
            </CriteriaList>
          </div>
        )}
        {task.parent && (
          <TaskRefs>
            <TaskRefRow to={link(task.parent.ref)} task={asRefTask(task.parent)} lead="Sub-task of" refSm title="Parent task" faces={faces} />
          </TaskRefs>
        )}
      </div>

      {task.subtasks.length > 0 && (
        <SubtasksSection tasks={task.subtasks}>
          {task.subtasks.map((s) => <TaskRefRow key={s.ref} to={link(s.ref)} task={asRefTask(s)} faces={faces} />)}
        </SubtasksSection>
      )}

      {messages.length > 0 && (
        <Section title="Activity" className="td-activity">
          <div className="td-thread sh-thread">
            {messages.map((m) => {
              const posted = asAttachments(m.files);
              const generated = filesOnlyBody(m.body, posted);
              return (
                <ThreadRow key={m.id} rail={m.author ? <Avatar actor={asRef(m.author)} /> : undefined} files={generated && !posted.some(isPdf)}>
                  <ThreadLine who={m.author?.name ?? 'Someone'} at={m.createdAt} hand={m.hand}>
                    {m.hand ? <>raised a hand <HandIcon size={13} color="var(--text-5)" /></>
                      : generated ? attachedLine(posted.map((f) => f.filename), posted.every(isImage)) : 'commented'}
                  </ThreadLine>
                  {!generated && m.body && <CommentText body={m.body} actors={people} editedAt={m.editedAt} />}
                  {posted.length > 0 && <AttachmentGroup files={posted} />}
                </ThreadRow>
              );
            })}
          </div>
        </Section>
      )}
    </TaskLayout>
  );
}
