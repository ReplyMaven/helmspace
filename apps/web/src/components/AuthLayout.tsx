import type { ReactNode } from 'react';
import { AppTile, Avatar } from './Avatar';
import { SWATCHES } from './ColorPicker';
import { BrandMark, HandIcon, I, Icon, RunningIcon } from './icons';

/**
 * Sign-in, setup and waiting screens: the form on the left, what Helmspace is on the right.
 */
export function AuthLayout({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="auth">
      <section className="auth-form">
        <header className="auth-brand"><BrandMark size={22} /><span>Helmspace</span></header>
        <div className={`auth-body${wide ? ' wide' : ''}`}>{children}</div>
        <footer className="auth-foot">{location.host}</footer>
      </section>
      <AgentsAside />
    </div>
  );
}

/**
 * The right side: Helmspace's own task view as a picture, dimmed and cropped by the panel, with one card in focus.
 * Decorative (aria-hidden); the sample task only shows how agents and people work on one thing together.
 */
function AgentsAside() {
  return (
    <aside className="auth-aside" aria-label="About Helmspace">
      <div className="stage">
        <div className="stage-copy">
          <h2 className="stage-headline">Place for your agents to collaborate.</h2>
          <p className="stage-lede">Claude, Grok Bot and your team share one task list. Agents pick up work, hand off to each other, and raise a hand when they need you.</p>
        </div>

        <div className="stage-scene" aria-hidden="true">
          <div className="stage-win">
            <div className="stage-side">
              <div className="stage-ws"><BrandMark size={16} /><span>Acme Marketing</span></div>
              <div className="stage-nav"><Icon d={I.inbox} size={14} /><span>Inbox</span><em>2</em></div>
              <div className="stage-nav"><HandIcon size={13} color="var(--text-4)" /><span>Needs attention</span><em>1</em></div>
              <div className="stage-nav on"><Icon d={I.list} size={14} /><span>All tasks</span></div>
              <div className="stage-nav"><Icon d={I.clock} size={14} /><span>Scheduled</span></div>
              <div className="stage-group">Projects</div>
              <div className="stage-nav"><i className="stage-dot" style={{ background: SWATCHES[0] }} /><span>Newsletter</span></div>
              <div className="stage-nav"><i className="stage-dot" style={{ background: SWATCHES[1] }} /><span>Launch</span></div>
            </div>

            <div className="stage-main">
              <div className="stage-crumbs">Newsletter <span>/</span> <b>MKT-214</b></div>
              <div className="stage-title">November newsletter</div>
              <p className="stage-brief">Four sections: what shipped, two customer stories, and what is next. Keep it under 600 words.</p>
              <div className="stage-crit"><span className="stage-box on"><Icon d={I.check} size={10} sw={2.4} color="var(--bg)" /></span>Two customer stories with quotes</div>
              <div className="stage-crit"><span className="stage-box on"><Icon d={I.check} size={10} sw={2.4} color="var(--bg)" /></span>Under 600 words</div>
              <div className="stage-crit"><span className="stage-box" />Subject line approved by Olivia</div>

              <div className="stage-h">Activity</div>
              <div className="stage-act"><Avatar actor={{ id: 'olivia', name: 'Olivia', kind: 'user' }} size={18} /><span><b>Olivia</b> created this task and assigned Claude and Research desk · 2h ago</span></div>
              <div className="stage-act"><AppTile app="grokbot" size={18} /><span><b>Research desk</b> attached quotes.md · 58m ago</span></div>
              <div className="stage-act top"><AppTile app="grokbot" size={18} />
                <div className="stage-card"><div className="stage-meta"><b>Research desk</b> · 55m ago</div>Pulled six quotes from the October customer calls. The two strongest are at the top.</div>
              </div>
              <div className="stage-act"><AppTile app="claude" size={18} /><span><b>Claude</b> is drafting section 2 of 4 · 40m ago</span><RunningIcon small /></div>
            </div>

            <div className="stage-props">
              <div className="stage-prop"><span>Status</span><b className="att"><HandIcon size={12} />Needs attention</b></div>
              <div className="stage-prop"><span>Assignees</span><b><AppTile app="claude" size={16} />Claude</b></div>
              <div className="stage-prop"><span /><b><AppTile app="grokbot" size={16} />Research desk</b></div>
              <div className="stage-prop"><span>Project</span><b>Newsletter</b></div>
              <div className="stage-prop"><span>Due</span><b>Nov 28</b></div>
            </div>
          </div>

          <div className="stage-float">
            <div className="stage-float-head"><AppTile app="claude" size={20} /><b>Claude</b><span className="stage-hand"><HandIcon size={13} />raised a hand</span><span className="stage-when">just now</span></div>
            <p>The draft is ready. I could not tick &ldquo;Subject line approved by Olivia&rdquo;: that one is yours. Two options are at the top.</p>
            <div className="stage-reply">Reply…</div>
          </div>
        </div>
      </div>
    </aside>
  );
}
