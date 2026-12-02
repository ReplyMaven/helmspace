import { Link, Navigate, useParams } from 'react-router-dom';
import { I, Icon } from '../../components/icons';
import { Shell } from '../../components/Shell';
import { useCounts, useWs } from '../../data';
import { isAdmin } from '../../lib';
import { Agents } from './Agents';
import { General } from './General';
import { Github } from './Github';
import { Labels } from './Labels';
import { Members } from './Members';
import { Profile } from './Profile';
import { DocTitle } from '../../components/Meta';

const SECTIONS = [
  ['general', 'General'], ['members', 'Members'], ['agents', 'Agents'], ['labels', 'Labels'], ['github', 'GitHub'],
] as const;

export function SettingsPage() {
  return (
    <Shell active="settings" sidebar={false}>
      <SettingsFrame />
    </Shell>
  );
}

function SettingsFrame() {
  const { ws, info } = useWs();
  const { section = 'agents' } = useParams();
  const asking = useCounts(ws).data?.accessRequests ?? 0;
  const label = section === 'profile' ? 'Profile' : SECTIONS.find((s) => s[0] === section)?.[1];
  if (section === 'projects') return <Navigate to={`/w/${ws}/projects`} replace />;
  if (!label) return <Navigate to={`/w/${ws}/settings/agents`} replace />;
  const link = (key: string, text: string) => (
    <Link key={key} to={`/w/${ws}/settings/${key}`} className={`nav-item${section === key ? ' active' : ''}`} aria-current={section === key ? 'page' : undefined}>
      <span className="nav-label">{text}</span>
      {key === 'members' && asking > 0 && isAdmin(info.you.role) && <span className="nav-count attn" title={`${asking} asking to join`}>{asking}<span className="sr"> {asking === 1 ? 'person' : 'people'} asking to join</span></span>}
    </Link>
  );
  return (
    <>
      <DocTitle title={`Settings · ${label}`} />
      <nav aria-label="Settings" className="sidebar">
        <Link to={`/w/${ws}/tasks`} className="nav-item" style={{ gap: 8 }}><Icon d={I.back} size={14} sw={1.5} />Back to tasks</Link>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span className="nav-heading">Workspace</span>
          {SECTIONS.map(([k, l]) => link(k, l))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span className="nav-heading">Account</span>
          {link('profile', 'Profile')}
        </div>
      </nav>
      <main className="settings-main">
        <div className="settings-inner">
          {section === 'general' && <General />}
          {section === 'members' && <Members />}
          {section === 'agents' && <Agents />}
          {section === 'labels' && <Labels />}
          {section === 'github' && <Github />}
          {section === 'profile' && <Profile />}
        </div>
      </main>
    </>
  );
}
