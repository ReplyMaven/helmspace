import { useQuery } from '@tanstack/react-query';
import { useMemo, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, type ActorRef, type Attachment, type PublicActor, type PublicFile, type PublicTask, type PublicTaskRef } from '../api';
import { AttachmentGroup, isImage } from '../components/Attachments';
import { Avatar } from '../components/Avatar';
import { BrandMark, HandIcon, I, Icon, LabelPill, PriorityIcon, StatusIcon } from '../components/icons';
import { Markdown } from '../components/Markdown';
import { WorkspaceMark } from '../components/Workspace';
import { useMe } from '../data';
import { fullTime, priorityMeta, STATUS, when } from '../lib';
import { Helmet } from 'react-helmet-async';

/**
 * A task someone shared with a public link (/s/<token>), and its sub-tasks (/s/<token>/<ref>): the task page as a person
 * sees it, read-only and with no sign-in. Nothing on it changes the task or leads into the workspace.
 */
export function SharedTaskPage() {
  const { token = '', ref } = useParams();
  const q = useQuery({
    queryKey: ['share', token, ref ?? null],
    queryFn: () => api.get<PublicTask>(`/api/share/${encodeURIComponent(token)}${ref ? `/${encodeURIComponent(ref)}` : ''}`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    staleTime: 60_000,
  });
  const t = q.data?.task;
  // A teammate who opens the public link can go to the task in Helmspace itself.
  const me = useMe();
  const member = q.data && me.data?.workspaces.some((w) => w.slug === q.data.workspace.slug);

  return (
    <div className="sh-page">
      {/* Shared pages stay out of search engines (the server also says so in X-Robots-Tag). */}
      <Helmet>
        <title>{t ? `${t.ref} ${t.title}` : 'Shared task'}</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <header className="topbar sh-top">
        {q.data ? (
          <span className="sh-ws">
            <WorkspaceMark ws={q.data.workspace} size={20} />
            <span className="ellipsis">{q.data.workspace.name}</span>
            {t && <><span aria-hidden="true" className="td-sep">/</span><span className="ref">{t.ref}</span></>}
          </span>
        ) : <span />}
        <span className="spacer" />
        {member && t
          ? <a className="btn btn-secondary sm" href={`/w/${q.data!.workspace.slug}/t/${t.ref}`}>Open in Helmspace</a>
          : <span className="pill"><Icon d={I.globe} size={12} sw={1.5} />View only</span>}
      </header>
      {q.isPending && (
        <div className="td-layout" aria-busy="true">
          <div className="td-main"><div className="td-col"><div className="td-intro">
            <span className="sr" role="status">Loading…</span>
            <span className="skel" style={{ height: 22, width: '55%', margin: '5px 0' }} />
            <span className="skel" style={{ width: '90%' }} />
            <span className="skel" style={{ width: '70%' }} />
          </div></div></div>
          <aside className="td-aside" aria-hidden="true" />
        </div>
      )}
      {q.error && <Unavailable error={q.error} />}
      {q.data && <SharedBody data={q.data} token={token} />}
      <footer className="sh-foot">
        <a href="/" className="sh-brand"><BrandMark size={16} /><span>Shared from Helmspace</span></a>
      </footer>
    </div>
  );
}

function Unavailable({ error }: { error: Error }) {
  const gone = error instanceof ApiError && error.status === 404;
  return (
    <div className="td-main">
      <div className="td-col">
        <div className="td-intro">
          <h1 className="sh-title">{gone ? 'This link doesn’t open' : 'This task could not be loaded'}</h1>
          <p className="sh-lede">{gone ? 'It may have been turned off, or the task was deleted. Ask whoever sent it for a new one.' : error.message}</p>
        </div>
      </div>
    </div>
  );
}

/** Files as the app's attachment views take them. Nobody is named as their uploader on a shared page. */
const asAttachments = (files: PublicFile[]): Attachment[] =>
  files.map((f) => ({ ...f, uploadedBy: null, createdAt: 0, commentId: null }));

const asRef = (a: PublicActor): ActorRef => ({ id: a.id, name: a.name, kind: a.kind, ...(a.app ? { app: a.app } : {}), ...(a.avatarUrl !== undefined ? { avatarUrl: a.avatarUrl } : {}) });

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="td-prop">
      <span className="td-prop-label">{label}</span>
      <div className="td-prop-value">{children}</div>
    </div>
  );
}

function SharedBody({ data, token }: { data: PublicTask; token: string }) {
  const { task, messages, root } = data;
  const people = useMemo(() => {
    const all = [...data.people, ...task.assignees, ...messages.flatMap((m) => (m.author ? [m.author] : []))];
    return new Map(all.map((a) => [a.id, asRef(a)]));
  }, [data, task, messages]);
  const link = (r: string) => (r === root.ref ? `/s/${token}` : `/s/${token}/${r}`);
  const met = task.criteria.filter((c) => c.met).length;
  const files = asAttachments(task.files);
  return (
    <div className="td-layout">
      <main className="td-main">
        <div className="td-col">
          <div className="td-intro">
            <h1 className="sh-title">{task.title}</h1>
            {task.description.trim() && <Markdown text={task.description} actors={people} className="md" />}
            {task.criteria.length > 0 && (
              <section className="td-criteria" aria-labelledby="sh-criteria">
                <h2 id="sh-criteria" className="td-crit-head">Acceptance criteria<span aria-hidden="true"> · </span><span className="sr">, </span>{met} of {task.criteria.length}</h2>
                {task.criteria.map((c, i) => (
                  <div key={i} className={`td-crit sh-crit${c.met ? ' met' : ''}`}>
                    <span className="td-check" role="img" aria-label={c.met ? 'Met' : 'Not met yet'}>
                      {c.met
                        ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3 3 7-7.5" stroke="var(--done)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 8h7" stroke="var(--text-6)" strokeWidth="1.8" strokeLinecap="round" /></svg>}
                    </span>
                    <span className="td-crit-text open">{c.text}</span>
                  </div>
                ))}
              </section>
            )}
            {task.parent && <SharedRef to={link(task.parent.ref)} task={task.parent} label="Sub-task of" />}
          </div>

          {task.subtasks.length > 0 && (
            <section className="td-section" aria-labelledby="sh-subtasks">
              <div className="td-sec-head">
                <h2 id="sh-subtasks">Sub-tasks</h2>
                <span className="td-count">{task.subtasks.filter((s) => s.status === 'done').length} of {task.subtasks.length}</span>
              </div>
              <div className="td-sub-list">
                {task.subtasks.map((s) => <SharedRef key={s.ref} to={link(s.ref)} task={s} />)}
              </div>
            </section>
          )}

          {messages.length > 0 && (
            <section className="td-activity" aria-labelledby="sh-thread">
              <h2 id="sh-thread">Activity</h2>
              <div className="td-thread sh-thread">
                {messages.map((m) => {
                  const posted = asAttachments(m.files);
                  const generated = posted.length > 0 && (m.body === `Attached ${posted.length} files` || (posted.length === 1 && m.body === `Attached ${posted[0]!.filename}`));
                  return (
                    <div key={m.id} className="td-row">
                      <div className="td-rail">{m.author ? <Avatar actor={asRef(m.author)} /> : <span aria-hidden="true" className="td-rail-dot"><span /></span>}</div>
                      <div className="td-row-body">
                        <p className={`td-line${m.hand ? ' hand' : ''}`}>
                          <span className="who">{m.author?.name ?? 'Someone'}</span> {m.hand ? <>raised a hand <HandIcon size={13} color="var(--text-5)" /></> : generated ? 'attached files' : 'commented'}{' '}
                          <span className="when" title={fullTime(m.createdAt)}>· {when(m.createdAt)}</span>
                        </p>
                        {!generated && m.body && (
                          <div className="td-card">
                            <Markdown text={m.body} actors={people} className="md" />
                            {m.editedAt && <span className="td-edited" title={fullTime(m.editedAt)}>Edited</span>}
                          </div>
                        )}
                        {posted.length > 0 && <AttachmentGroup files={posted} />}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </main>

      <aside aria-label="Task properties" className="td-aside">
        <div className="td-aside-inner sh-aside">
          <section>
            <h2>Properties</h2>
            <Prop label="Status"><span className="sh-val"><StatusIcon status={task.status} assignees={task.assignees.map(asRef)} />{STATUS[task.status].label}</span></Prop>
            {task.priority > 0 && <Prop label="Priority"><span className="sh-val"><PriorityIcon priority={task.priority} />{priorityMeta(task.priority).label}</span></Prop>}
            {task.dueDate && <Prop label="Due"><span className="sh-val">{new Date(`${task.dueDate}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></Prop>}
            {task.completedAt && task.status === 'done' && <Prop label="Done"><span className="sh-val" title={fullTime(task.completedAt)}>{when(task.completedAt)}</span></Prop>}
            {task.labels.length > 0 && <Prop label="Labels"><span className="sh-val sh-wrap">{task.labels.map((l) => <LabelPill key={l.name} name={l.name} color={l.color} />)}</span></Prop>}
          </section>

          {task.assignees.length > 0 && (
            <section>
              <h2>Assignees</h2>
              {task.assignees.map((a) => (
                <div key={a.id} className="td-assignee">
                  <Avatar actor={asRef(a)} size={22} />
                  <span className="td-assignee-name">{a.name}</span>
                  {a.kind === 'agent' && <span className="td-sub-note">Agent</span>}
                </div>
              ))}
            </section>
          )}

          {files.length > 0 && (
            <section>
              <h2>Files</h2>
              {files.map((f) => (
                <a key={f.id} className="td-file" href={f.url} target="_blank" rel="noopener noreferrer">
                  <Icon d={isImage(f) ? I.image : I.file} size={14} sw={1.3} color="var(--text-4)" />
                  <span className="td-file-name">{f.filename}</span>
                </a>
              ))}
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}

function SharedRef({ to, task, label }: { to: string; task: PublicTaskRef; label?: string }) {
  return (
    <Link to={to} className={label ? 'td-parent' : 'td-sub'}>
      {label && <span className="td-parent-of">{label}</span>}
      <StatusIcon status={task.status} assignees={task.assignees.map(asRef)} />
      <span className="ref td-sub-ref">{task.ref}</span>
      <span className="ellipsis grow">{task.title}</span>
      {!label && task.assignees.length > 0 && (
        <span className="sh-faces">{task.assignees.slice(0, 3).map((a) => <Avatar key={a.id} actor={asRef(a)} size={18} />)}</span>
      )}
    </Link>
  );
}
