import { Navigate, useParams } from 'react-router-dom';
import { I } from '../../components/icons';
import { DocTitle } from '../../components/Meta';
import { Shell } from '../../components/Shell';
import { useCounts, useWs } from '../../data';
import { isAdmin } from '../../lib';
import { Count, NavItem } from '../../ui';
import { Agents } from './Agents';
import { General } from './General';
import { Github } from './Github';
import { Labels } from './Labels';
import { Members } from './Members';
import { Profile } from './Profile';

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
  const item = (key: string, text: string) => {
    const waiting = key === 'members' && isAdmin(info.you.role) ? asking : 0;
    return (
      <NavItem key={key} to={`/w/${ws}/settings/${key}`} label={text} active={section === key} title={waiting ? `${waiting} asking to join` : undefined}>
        {waiting > 0 && <><Count n={waiting} tone="attn" /><span className="sr"> {waiting === 1 ? 'person' : 'people'} asking to join</span></>}
      </NavItem>
    );
  };
  return (
    <>
      <DocTitle title={`Settings · ${label}`} />
      <nav aria-label="Settings" className="sidebar s-nav">
        <NavItem to={`/w/${ws}/tasks`} icon={I.back} label="Back to tasks" />
        <div className="s-nav-group">
          <span className="nav-heading">Workspace</span>
          {SECTIONS.map(([k, l]) => item(k, l))}
        </div>
        <div className="s-nav-group">
          <span className="nav-heading">Account</span>
          {item('profile', 'Profile')}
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
