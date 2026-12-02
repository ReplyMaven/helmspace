import { useEffect, useRef, useState } from 'react';
import { I, Icon } from '../../components/icons';
import { ENTERPRISE, SiteFooter, SiteHeader } from './site';
import './landing.css';
import { PageMeta } from '../../components/Meta';
import { newKey } from '../../lib';

/**
 * helmspace.sh/contact-sales: the Enterprise inquiry form, a GoodInbound form embedded the way its widget does it
 * (an iframe with `embed=1`, resized by its `gi-height` messages), without loading the widget's script, so the page
 * keeps `script-src 'self'`.
 */
const GOODINBOUND = 'https://goodinbound.com';
/**
 * ReplyMaven's sales form on GoodInbound, shared by both products: its hidden `product` field says which one the
 * inquiry is about.
 */
const FORM = { project: 'replymaven', form: 'contact-sales', hidden: { product: 'helmspace' } };
/** The page's own colors. The project's background and banner images are cleared, so neither shows through. */
const THEME = { backgroundColor: '#0b0c0e', textColor: '#ecedef', primaryBg: '#ecedef', primaryText: '#0b0c0e', borderRadius: 6, fontFamily: 'Inter', backgroundImage: '', bannerImage: '' };
/** Parameters the form keeps for itself; the visitor's own query string never sets them. */
const RESERVED = new Set(['embed', 'theme', 'gi_source', 'gi_journey', 'gi_page', 'gi_ref', 'gi_fbp', 'gi_fbc',
  'hide_banner', 'hide_branding', 'hide_title', 'hide_intro', 'hide_avatar', 'hide_media']);

/** The form's address, with the parameters GoodInbound's embed reads. */
function formUrl(): string {
  const url = new URL(`${GOODINBOUND}/${FORM.project}/${FORM.form}`);
  // This page's query string (campaign tags, prefills) goes with the inquiry.
  for (const [k, v] of new URLSearchParams(location.search)) if (!RESERVED.has(k)) url.searchParams.append(k, v);
  url.searchParams.set('embed', '1');
  url.searchParams.set('theme', btoa(JSON.stringify(THEME)));
  // Hidden values win over the query string.
  for (const [k, v] of Object.entries(FORM.hidden)) url.searchParams.set(k, v);
  for (const part of ['banner', 'title', 'intro', 'branding']) url.searchParams.set(`hide_${part}`, '1');
  // Attribution: one journey per tab, and the page and referrer the visitor came from.
  url.searchParams.set('gi_source', 'widget');
  url.searchParams.set('gi_journey', journeyId());
  const page = new URL(location.href);
  page.hash = '';
  url.searchParams.set('gi_page', page.toString().slice(0, 1000));
  const ref = externalReferrer();
  if (ref) url.searchParams.set('gi_ref', ref.slice(0, 1000));
  return url.toString();
}

/** Where the visitor came from, only from another site: a page here can be a private share link (/s/<token>). */
function externalReferrer(): string | null {
  try {
    return document.referrer && new URL(document.referrer).origin !== location.origin ? document.referrer : null;
  } catch {
    return null;
  }
}

function journeyId(): string {
  const key = `goodinbound:analytics:journey:${FORM.project}:form:${FORM.form}`;
  try {
    const stored = sessionStorage.getItem(key);
    if (stored && /^[0-9a-z-]{16,64}$/i.test(stored)) return stored;
    const id = newKey();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return newKey();
  }
}

export default function ContactSales() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [src] = useState(formUrl);
  const [height, setHeight] = useState(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== GOODINBOUND || e.source !== frame.current?.contentWindow) return;
      const data = e.data as { type?: string; height?: number } | null;
      if (data?.type === 'gi-height' && typeof data.height === 'number' && Number.isFinite(data.height) && data.height > 0) {
        // The thank-you view is shorter than the form: keep the tallest height so the page does not jump.
        setHeight((h) => Math.max(h, Math.min(10_000, Math.ceil(data.height!))));
        setState('ready');
      }
    };
    window.addEventListener('message', onMessage);
    // The form stays hidden until it reports its height; one that never does (an error page) did not load.
    const timer = setTimeout(() => setState((s) => (s === 'loading' ? 'error' : s)), 15_000);
    return () => { window.removeEventListener('message', onMessage); clearTimeout(timer); };
  }, []);

  return (
    <div className="lp">
      <PageMeta title="Talk to sales | Helmspace" description="Helmspace Enterprise: your cloud or ours, a 99.9% uptime SLA and priority support with a 2-hour response time." path="/contact-sales" />
      <SiteHeader />
      <main className="lp-wrap lp-sales">
        <div className="lp-sales-text">
          <h1 className="lp-h1 lp-h1-sm">Talk to sales</h1>
          <p className="lp-body">Tell us about your team and what you need. We reply within one business day.</p>
          <ul className="lp-checklist">
            {ENTERPRISE.map((f) => <li key={f}><Icon d={I.check} size={16} sw={1.5} />{f}</li>)}
          </ul>
        </div>
        <div className="lp-sales-form" style={height ? { minHeight: height } : undefined}>
          {state === 'loading' && <p className="lp-form-note" role="status">Loading the form…</p>}
          {state === 'error' && <p className="lp-form-note" role="alert">The form did not load. Reload the page to try again.</p>}
          <iframe ref={frame} title="Talk to sales" src={src} allow="clipboard-write"
            style={{ height: height || 560, visibility: state === 'ready' ? 'visible' : 'hidden' }} />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
