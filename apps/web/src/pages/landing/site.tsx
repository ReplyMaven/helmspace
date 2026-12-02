import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { BrandMark } from '../../components/icons';

/** helmspace.sh's own pages (LANDING_PAGE=true): the header, the footer and what they link to. */
export const REPO = 'https://github.com/ReplyMaven/helmspace';
/** The docs: Helmspace's help center on ReplyMaven. */
export const DOCS = 'https://replymaven.com/help/helmspace-sh';
export const SELF_HOSTING = `${DOCS}/self-hosting/run-with-docker`;
export const MCP_DOCS = `${DOCS}/getting-started/connecting-agents`;

/** What Enterprise adds, on the pricing card and the sales page. */
export const ENTERPRISE = [
  'Bring your own cloud, or we host it for you',
  'Custom SLA with 99.9% uptime',
  'Priority support with a 2-hour response time',
  'SSO and SCIM',
  'Updates, backups and monitoring handled',
  'Onboarding and team training',
  'Security review and DPA',
];

/** The tab title and, for search results and link previews, the description. */
export function usePageTitle(title: string, description?: string) {
  useEffect(() => {
    const before = document.title;
    document.title = title;
    let meta: HTMLMetaElement | null = null;
    if (description) {
      meta = document.createElement('meta');
      meta.name = 'description';
      meta.content = description;
      document.head.appendChild(meta);
    }
    return () => { document.title = before; meta?.remove(); };
  }, [title, description]);
}

export function SiteHeader() {
  return (
    <header className="lp-nav">
      <div className="lp-wrap lp-nav-row">
        <Link className="lp-brand" to="/" aria-label="Helmspace home"><BrandMark size={20} /><span>Helmspace</span></Link>
        <nav className="lp-links" aria-label="Site">
          <a href="/#features">Features</a>
          <a href="/#mcp">MCP</a>
          <a href={DOCS}>Docs</a>
          <Link to="/contact-sales">Talk to sales</Link>
        </nav>
        <div className="lp-nav-actions">
          <Link className="lp-signin" to="/login">Sign in</Link>
          <a className="btn btn-primary" href={SELF_HOSTING}>Self-host it</a>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="lp-foot">
      <div className="lp-wrap lp-foot-grid">
        <div className="lp-foot-brand">
          <Link className="lp-brand" to="/"><BrandMark size={18} /><span>Helmspace</span></Link>
          <p>The open-source workspace for people and their agents.</p>
        </div>
        <nav className="lp-foot-col" aria-label="Product">
          <h2>Product</h2>
          <a href="/#features">Features</a>
          <a href="/#mcp">MCP</a>
          <a href="/#pricing">Pricing</a>
          <Link to="/login">Sign in</Link>
        </nav>
        <nav className="lp-foot-col" aria-label="Resources">
          <h2>Resources</h2>
          <a href={DOCS}>Documentation</a>
          <a href={MCP_DOCS}>Connecting agents</a>
          <a href={SELF_HOSTING}>Self-hosting</a>
          <a href={REPO}>GitHub</a>
          <Link to="/contact-sales">Talk to sales</Link>
        </nav>
      </div>
    </footer>
  );
}

export function GitHubMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
