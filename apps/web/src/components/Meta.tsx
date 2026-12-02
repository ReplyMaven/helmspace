import { Helmet } from 'react-helmet-async';
import { useSite } from '../data';

/** Search results and link previews. index.html carries the same text for crawlers that don't run the app. */
export const SITE_DESCRIPTION = 'Open-source, Linear-inspired collaboration workspace for your team and agents. 100% agent-native with comprehensive MCP tools, routines and agent profiles, docs and more.';

/** What every page has unless it says otherwise. */
export function SiteMeta() {
  return (
    <Helmet defaultTitle="Helmspace">
      <meta name="description" content={SITE_DESCRIPTION} />
    </Helmet>
  );
}

/** An app page's tab title: "Helmspace · Inbox". */
export function DocTitle({ title }: { title: string | null | undefined }) {
  return title ? <Helmet><title>{`Helmspace · ${title}`}</title></Helmet> : null;
}

/**
 * One of the site's public pages: its own title, the description search engines show, and its canonical address, on
 * the server's PUBLIC_URL whatever host the page was reached by.
 */
export function PageMeta({ title, description, path }: { title: string; description: string; path: string }) {
  const origin = useSite().data?.publicUrl ?? window.location.origin;
  return (
    <Helmet>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={`${origin}${path}`} />
    </Helmet>
  );
}
