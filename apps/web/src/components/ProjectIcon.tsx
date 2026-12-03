import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Project } from '../api';
import { I, Icon } from './icons';
import { Popover, usePopover } from '../ui/Popover';
import { SWATCHES, SWATCH_NAMES } from './ColorPicker';
import { Switch } from '../ui/controls';

type Glyph = { name: string; d: string; words: string };

/**
 * The project glyphs (16px grid, 1.4 strokes in the project's color), in the picker's rows of ten.
 * Together with the status circles and 'progress', the same set as the server's PROJECT_ICONS.
 */
const GROUPS: [string, Record<string, Glyph>][] = [
  ['Content', {
    pen: { name: 'Pen', d: 'M3 13l2.6-.6 6.6-6.6-2-2-6.6 6.6L3 13zM9.2 4.8l2 2', words: 'blog post article write copy' },
    doc: { name: 'Document', d: 'M4.5 2.5h5l2.5 2.5v8.5h-7.5zM9.5 2.5V5H12M6.5 8h3M6.5 10.5h3', words: 'report whitepaper case study brief' },
    book: { name: 'Book', d: 'M3 3.5h3.5c1 0 1.5.6 1.5 1.5V13c0-.8-.6-1.3-1.5-1.3H3zM13 3.5H9.5c-1 0-1.5.6-1.5 1.5V13c0-.8.6-1.3 1.5-1.3H13z', words: 'guide ebook course playbook' },
    quote: { name: 'Quote', d: 'M3 8.5V7.2c0-1.8.9-2.9 2.6-3.5M3 8.5h2.7v3.2H3zM9 8.5V7.2c0-1.8.9-2.9 2.6-3.5M9 8.5h2.7v3.2H9z', words: 'testimonial review pr press' },
    slides: { name: 'Slides', d: 'M2.5 3h11M3.5 3v6.5c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V3M8 10.5v2.3M6 13.5h4M5.8 8l1.6-1.6 1.4 1.1 1.6-1.8', words: 'deck presentation pitch' },
    image: { name: 'Image', d: 'M4 3h8c.8 0 1.5.7 1.5 1.5v7c0 .8-.7 1.5-1.5 1.5H4c-.8 0-1.5-.7-1.5-1.5v-7C2.5 3.7 3.2 3 4 3zM3 11.5l3.5-3 2.5 2.2 2-1.7 2.5 2.2M6 5.3a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z', words: 'photo graphic visual design' },
    camera: { name: 'Camera', d: 'M2.5 5.8c0-.7.6-1.3 1.3-1.3h1.7l1-1.5h3l1 1.5h1.7c.7 0 1.3.6 1.3 1.3v5.9c0 .7-.6 1.3-1.3 1.3H3.8c-.7 0-1.3-.6-1.3-1.3zM8 6.3a2.3 2.3 0 110 4.6 2.3 2.3 0 010-4.6z', words: 'photo shoot photography' },
    video: { name: 'Video', d: 'M3.5 4.5h5.5c.8 0 1.5.7 1.5 1.5v4c0 .8-.7 1.5-1.5 1.5H3.5c-.8 0-1.5-.7-1.5-1.5V6c0-.8.7-1.5 1.5-1.5zM10.5 7l3.5-2v6l-3.5-2', words: 'youtube reel film' },
    mic: { name: 'Microphone', d: 'M8 2.5c1.1 0 2 .9 2 2v3c0 1.1-.9 2-2 2s-2-.9-2-2v-3c0-1.1.9-2 2-2zM4 7.5a4 4 0 008 0M8 11.5v2', words: 'podcast audio interview' },
    palette: { name: 'Palette', d: 'M8 2.5a5.5 5.5 0 000 11c.8 0 1.3-.5 1.3-1.2 0-.9-.7-1.1-.7-1.9 0-.6.5-1 1.1-1h1.6c1.2 0 2.2-1 2.2-2.2C13.5 4.6 11 2.5 8 2.5zM5.2 8h.01M6.3 5.4h.01M9.3 5h.01', words: 'brand design creative color' },
  }],
  ['Channels', {
    megaphone: { name: 'Megaphone', d: 'M3.5 6.5h2l5.5-3v9l-5.5-3h-2zM5.5 9.5l.8 3', words: 'social announce pr' },
    mail: { name: 'Mail', d: 'M4.3 4h7.4c1 0 1.8.8 1.8 1.8v4.9c0 1-.8 1.8-1.8 1.8H4.3c-1 0-1.8-.8-1.8-1.8V5.8c0-1 .8-1.8 1.8-1.8zM3 5l5 3.5L13 5', words: 'newsletter email' },
    chat: { name: 'Chat', d: 'M3.5 3.5h9c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H7.2l-2.7 2.2v-2.2h-1c-.6 0-1-.4-1-1v-6c0-.6.4-1 1-1z', words: 'social community comments messages dm' },
    hash: { name: 'Hashtag', d: 'M6.6 2.5l-1.2 11M10.6 2.5l-1.2 11M3 6h10.5M2.5 10H13', words: 'social twitter instagram linkedin tiktok' },
    globe: { name: 'Globe', d: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM2.5 8h11M8 2.5c1.8 1.6 2.6 3.4 2.6 5.5s-.8 3.9-2.6 5.5c-1.8-1.6-2.6-3.4-2.6-5.5S6.2 4.1 8 2.5z', words: 'web site website international' },
    link: { name: 'Link', d: 'M7 9a2.6 2.6 0 003.7 0l2-2a2.6 2.6 0 00-3.7-3.7l-.9.9M9 7a2.6 2.6 0 00-3.7 0l-2 2a2.6 2.6 0 003.7 3.7l.9-.9', words: 'backlinks seo partnerships url outreach' },
    rss: { name: 'Feed', d: 'M3.5 3.5a9 9 0 019 9M3.5 7a5.5 5.5 0 015.5 5.5M4.2 12.3h.01', words: 'rss blog syndication' },
    share: { name: 'Share', d: 'M11.5 2.5a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM4.5 6.2a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM11.5 9.9a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6zM6.1 7.1l3.8-2.2M6.1 8.9l3.8 2.2', words: 'social distribution syndication' },
    bell: { name: 'Bell', d: 'M4.5 7a3.5 3.5 0 017 0v3l1.5 2H3l1.5-2zM6.5 13.6c.3.5.8.8 1.5.8s1.2-.3 1.5-.8', words: 'notifications push alerts' },
    phone: { name: 'Phone', d: 'M5.5 2h5c.6 0 1 .4 1 1v10c0 .6-.4 1-1 1h-5c-.6 0-1-.4-1-1V3c0-.6.4-1 1-1zM7.3 12h1.4', words: 'mobile sms app' },
  }],
  ['Growth', {
    rocket: { name: 'Rocket', d: 'M9.6 3.2c1.8-.9 3.6-.8 3.6-.8s.1 1.8-.8 3.6L9 9.4 6.6 7zM6.6 7l-2.3.4-1.3 1.5 2.4.7M9 9.4l-.4 2.3-1.5 1.3-.7-2.4', words: 'launch release ship' },
    target: { name: 'Target', d: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 5a3 3 0 110 6 3 3 0 010-6zM8 7.4a.6.6 0 110 1.2.6.6 0 010-1.2z', words: 'ads paid acquisition goals okr' },
    flag: { name: 'Flag', d: 'M4 13.5V3M4 3.5h7.5l-1.5 2.5 1.5 2.5H4', words: 'milestone goal' },
    star: { name: 'Star', d: 'M8 2.8l1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 11l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5z', words: 'favorite featured' },
    trophy: { name: 'Trophy', d: 'M5 2.5h6v3.5a3 3 0 01-6 0zM5 3.8H3.2c0 1.8.8 2.8 2.2 3M11 3.8h1.8c0 1.8-.8 2.8-2.2 3M8 9v3.5M5.5 13.5h5', words: 'awards wins competition contest' },
    gift: { name: 'Gift', d: 'M2.5 5.5h11V8h-11zM3.5 8v5.5h9V8M8 5.5v8M8 5.5C7.5 3.5 5 2.5 4.6 3.9 4.3 5 6 5.5 8 5.5zM8 5.5c.5-2 3-3 3.4-1.6.3 1.1-1.4 1.6-3.4 1.6z', words: 'giveaway promo referral holiday' },
    tag: { name: 'Tag', d: 'M2.5 3v4.2c0 .3.1.5.3.7l5.6 5.6c.4.4 1 .4 1.4 0l3.7-3.7c.4-.4.4-1 0-1.4L7.9 2.8c-.2-.2-.4-.3-.7-.3H3c-.3 0-.5.2-.5.5zM5.3 5.3h.01', words: 'pricing discount offer sale' },
    bolt: { name: 'Bolt', d: 'M9 2L3.5 9H8l-1 5 5.5-7H8z', words: 'quick wins automation fast' },
    funnel: { name: 'Funnel', d: 'M2.5 3.5h11l-4.3 5v4l-2.4 1.5V8.5z', words: 'conversion leads cro' },
    magnet: { name: 'Magnet', d: 'M3.5 2.5v5.5a4.5 4.5 0 009 0V2.5h-3V8a1.5 1.5 0 01-3 0V2.5zM3.5 5.5h3M9.5 5.5h3', words: 'lead gen inbound' },
  }],
  ['Research', {
    chart: { name: 'Chart', d: 'M3 13V3M3 13h10M6 10.5V8M8.8 10.5V6M11.5 10.5V9', words: 'analytics metrics data kpi' },
    pie: { name: 'Pie chart', d: 'M12.8 9.5A5.3 5.3 0 117 3.2M9 2.3a5 5 0 015 5H9z', words: 'share of voice market report' },
    trend: { name: 'Trend', d: 'M2.5 11.5l4-4 2.5 2.5 4.5-4.5M10 5.5h3.5V9', words: 'growth trends performance' },
    search: { name: 'Search', d: 'M7 2.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9zM10.3 10.3l3.2 3.2', words: 'seo keywords research' },
    bulb: { name: 'Idea', d: 'M6 11.5h4M6.5 13.5h3M8 2.5a4 4 0 00-2.4 7.2c.3.3.4.6.4 1v.3h4v-.3c0-.4.1-.7.4-1A4 4 0 008 2.5z', words: 'bulb ideas insight brainstorm' },
    flask: { name: 'Experiment', d: 'M6 2.5h4M6.8 2.5v4L3.2 12.3c-.4.6.1 1.2.7 1.2h8.2c.6 0 1.1-.6.7-1.2L9.2 6.5v-4M4.6 10h6.8', words: 'flask test ab lab' },
    eye: { name: 'Eye', d: 'M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8zM8 6.2a1.8 1.8 0 110 3.6 1.8 1.8 0 010-3.6z', words: 'monitoring awareness listening competitors' },
    clipboard: { name: 'Survey', d: 'M5.7 3H4.5c-.6 0-1 .4-1 1v9c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V4c0-.6-.4-1-1-1h-1.2M6.2 2h3.6v2H6.2zM6 8h4M6 10.5h2.5', words: 'clipboard audit poll' },
    compass: { name: 'Compass', d: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM10.4 5.6L9 9l-3.4 1.4L7 7z', words: 'strategy direction positioning' },
    map: { name: 'Map', d: 'M2.5 4l3.7-1.5 3.6 1.5 3.7-1.5v9.5l-3.7 1.5-3.6-1.5-3.7 1.5zM6.2 2.5V12M9.8 4v9.5', words: 'journey roadmap market' },
  }],
  ['Work', {
    bot: { name: 'Agent', d: 'M4.5 5.5h7c.8 0 1.5.7 1.5 1.5v4.5c0 .8-.7 1.5-1.5 1.5h-7c-.8 0-1.5-.7-1.5-1.5V7c0-.8.7-1.5 1.5-1.5zM8 5.5V3.2M8 2.6h.01M6.2 8.6v1M9.8 8.6v1M1.6 8.5v2M14.4 8.5v2', words: 'bot ai automation robot' },
    sparkles: { name: 'Sparkles', d: 'M7 2.5c.4 2.3 1.4 3.4 3.7 3.8-2.3.4-3.3 1.5-3.7 3.8-.4-2.3-1.4-3.4-3.7-3.8C5.6 5.9 6.6 4.8 7 2.5zM11.5 9.5c.2 1.2.8 1.8 2 2-1.2.2-1.8.8-2 2-.2-1.2-.8-1.8-2-2 1.2-.2 1.8-.8 2-2z', words: 'ai generate magic' },
    code: { name: 'Code', d: 'M5.5 5L2.5 8l3 3M10.5 5l3 3-3 3M9 3.5l-2 9', words: 'dev engineering api' },
    sliders: { name: 'Ops', d: 'M2.5 5h5M11.5 5h2M2.5 11h2M8.5 11h5M9.5 3.3a1.7 1.7 0 110 3.4 1.7 1.7 0 010-3.4zM6.5 9.3a1.7 1.7 0 110 3.4 1.7 1.7 0 010-3.4z', words: 'sliders operations settings tools' },
    inbox: { name: 'Inbox', d: 'M2.5 9l1.6-5.2c.1-.5.5-.8 1-.8h5.8c.5 0 .9.3 1 .8L13.5 9v3.5c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1zM2.5 9h3l1 1.5h3l1-1.5h3', words: 'requests intake triage' },
    folder: { name: 'Folder', d: 'M2.5 4.5c0-.6.4-1 1-1h3l1.5 1.5h4.5c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1z', words: 'assets files archive' },
    box: { name: 'Box', d: 'M8 2.2l5.5 3v6L8 14.2l-5.5-3v-6zM2.5 5.2L8 8.2l5.5-3M8 8.2v6M5.2 3.7l5.5 3', words: 'product package shipping' },
    checklist: { name: 'Checklist', d: 'M2.5 4.2l1.2 1.2 2-2.2M2.5 10.2l1.2 1.2 2-2.2M8 4.5h5.5M8 10.5h5.5', words: 'todo tasks process onboarding' },
    calendar: { name: 'Calendar', d: 'M4 3.5h8c.8 0 1.5.7 1.5 1.5v7c0 .8-.7 1.5-1.5 1.5H4c-.8 0-1.5-.7-1.5-1.5V5c0-.8.7-1.5 1.5-1.5zM2.5 6.5h11M5.5 2v3M10.5 2v3', words: 'event webinar conference schedule' },
    clock: { name: 'Clock', d: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 5v3.2l2.2 1.3', words: 'deadline time recurring' },
  }],
  ['People and money', {
    users: { name: 'People', d: 'M6 4a2 2 0 110 4 2 2 0 010-4zM2.5 12.5c.4-2 1.8-3 3.5-3s3.1 1 3.5 3M11 4.9a1.6 1.6 0 110 3.2 1.6 1.6 0 010-3.2zM10.5 9.6c1.5 0 2.6.9 3 2.9', words: 'users team community customers' },
    user: { name: 'Person', d: 'M8 2.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM3.5 13.5c.5-2.6 2.3-4 4.5-4s4 1.4 4.5 4', words: 'user persona profile' },
    heart: { name: 'Heart', d: 'M8 13s-5-3-5-6.5A2.7 2.7 0 018 5a2.7 2.7 0 015 1.5C13 10 8 13 8 13z', words: 'love community customer loyalty' },
    headset: { name: 'Support', d: 'M3 9.5V8a5 5 0 0110 0v1.5M3 9.5c0-.6.4-1 1-1h.5c.6 0 1 .4 1 1v2c0 .6-.4 1-1 1H4c-.6 0-1-.4-1-1zM13 9.5c0-.6-.4-1-1-1h-.5c-.6 0-1 .4-1 1v2c0 .6.4 1 1 1h.5c.6 0 1-.4 1-1zM13 11.5c0 1.4-1.1 2-2.5 2H9', words: 'headset help service' },
    building: { name: 'Company', d: 'M3 13.5V3.5c0-.6.4-1 1-1h5c.6 0 1 .4 1 1v10M10 6.5h2c.6 0 1 .4 1 1v6M2 13.5h12M5.5 5h2M5.5 7.5h2M5.5 10h2', words: 'building b2b enterprise accounts abm partners' },
    briefcase: { name: 'Briefcase', d: 'M3.5 5h9c.6 0 1 .4 1 1v6.5c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1V6c0-.6.4-1 1-1zM6 5V3.5c0-.6.4-1 1-1h2c.6 0 1 .4 1 1V5M2.5 8.5h11', words: 'sales jobs hiring business' },
    cart: { name: 'Cart', d: 'M2.5 3h1.6l1.4 7h7l1.2-5H5M6.5 12.8a.7.7 0 110 1.4.7.7 0 010-1.4zM11.5 12.8a.7.7 0 110 1.4.7.7 0 010-1.4z', words: 'shop store ecommerce' },
    coin: { name: 'Money', d: 'M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM9.8 6.2c-.3-.6-1-.9-1.8-.9-1 0-1.8.5-1.8 1.3 0 1.8 3.6.9 3.6 2.7 0 .8-.8 1.3-1.8 1.3-.9 0-1.6-.4-1.9-1M8 4.3v1M8 10.6v1.1', words: 'coin budget revenue finance cost' },
    card: { name: 'Card', d: 'M3.5 3.5h9c.6 0 1 .4 1 1v7c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1v-7c0-.6.4-1 1-1zM2.5 6.5h11M4.5 10h2.5', words: 'payments billing subscription' },
    pin: { name: 'Pin', d: 'M8 14s4.5-4 4.5-7.5a4.5 4.5 0 00-9 0C3.5 10 8 14 8 14zM8 4.8a1.7 1.7 0 110 3.4 1.7 1.7 0 010-3.4z', words: 'local location event venue' },
  }],
];
const GLYPHS: Record<string, Glyph> = Object.fromEntries(GROUPS.flatMap(([, g]) => Object.entries(g)));

/** Status circles picked by hand: a dashed ring, an empty ring, three quarters filling in, and done. */
const STATUSES = [
  { id: 'backlog', name: 'Backlog', q: -1, words: 'status someday' },
  { id: 'todo', name: 'Not started', q: 0, words: 'status planned todo 0' },
  { id: 'progress-25', name: '25%', q: 1, words: 'status progress quarter 25 percent' },
  { id: 'progress-50', name: '50%', q: 2, words: 'status progress half 50 percent' },
  { id: 'progress-75', name: '75%', q: 3, words: 'status progress 75 percent' },
  { id: 'done', name: 'Done', q: 4, words: 'status complete finished 100 percent' },
] as const;
const STATUS_Q: Record<string, number> = Object.fromEntries(STATUSES.map((s) => [s.id, s.q]));
/** The fixed circle that matches a number of quarters done, for "Follow tasks". */
const STATUS_AT = ['todo', 'progress-25', 'progress-50', 'progress-75', 'done'] as const;


/** 0–4 quarters of the project's top-level tasks done; 4 only when every one is. */
function quarters(progress?: { done: number; total: number }): 0 | 1 | 2 | 3 | 4 {
  if (!progress || progress.total === 0) return 0;
  if (progress.done >= progress.total) return 4;
  return Math.floor((progress.done / progress.total) * 4) as 0 | 1 | 2 | 3;
}

const WEDGE = ['', 'M8 8V3.5A4.5 4.5 0 0 1 12.5 8Z', 'M8 8V3.5A4.5 4.5 0 0 1 8 12.5Z', 'M8 8V3.5A4.5 4.5 0 1 1 3.5 8Z'];

/** A status circle: -1 dashed (backlog), 0–3 quarters filled in, 4 done. */
function StatusCircle({ q, color, size }: { q: number; color: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
      {q >= 4 ? (
        <>
          <circle cx="8" cy="8" r="7" fill={color} />
          <path d="M5 8.2l2 2 4-4.4" fill="none" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke={color} strokeWidth="1.5" strokeDasharray={q < 0 ? '1.8 1.47' : undefined} />
          {q > 0 && <path d={WEDGE[q]} fill={color} />}
        </>
      )}
    </svg>
  );
}

/**
 * A project's mark: its glyph in its color, a status circle, or ('progress') a circle that fills in quarters as its
 * tasks get done. `icon: null` draws an empty dashed outline (no project).
 */
export function ProjectIcon({ icon, color, progress, size = 14 }: { icon: string | null; color: string; progress?: { done: number; total: number }; size?: number }) {
  if (icon === 'progress') return <StatusCircle q={quarters(progress)} color={color} size={size} />;
  if (icon && STATUS_Q[icon] !== undefined) return <StatusCircle q={STATUS_Q[icon]!} color={color} size={size} />;
  const g = icon ? GLYPHS[icon] : undefined;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flex: 'none' }}>
      {g ? <path d={g.d} stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        : <circle cx="8" cy="8" r="5.75" stroke={color} strokeWidth="1.4" strokeDasharray="2.2 2.2" />}
    </svg>
  );
}

export function ProjectMark({ project, size }: { project: Pick<Project, 'icon' | 'color' | 'progress'>; size?: number }) {
  return <ProjectIcon icon={project.icon} color={project.color} progress={project.progress} size={size} />;
}

type Change = { icon?: string; color?: string };

export function ProjectIconPicker({ icon, color, progress, onChange, name }: {
  icon: string; color: string; progress?: { done: number; total: number }; onChange: (v: Change) => void; name?: string;
}) {
  const pop = usePopover();
  return (
    <>
      <button ref={pop.anchor} type="button" className="pi-trigger" aria-label={name ? `Icon of ${name}` : 'Project icon'} aria-haspopup="dialog" aria-expanded={pop.open} onClick={pop.toggle}>
        <ProjectIcon icon={icon} color={color} progress={progress} size={16} />
      </button>
      <Popover anchor={pop.anchor} open={pop.open} onClose={pop.close} label="Project icon" width={344} maxWidth={344} tabCycle>
        <IconGrid icon={icon} color={color} progress={progress} onChange={onChange} />
      </Popover>
    </>
  );
}

type Cell = { id: string; name: string; words: string };
const STATUS_CELLS: Cell[] = STATUSES.map(({ id, name, words }) => ({ id, name, words }));
const GLYPH_ROWS: [string, Cell[]][] = GROUPS.map(([title, g]) => [title, Object.entries(g).map(([id, { name, words }]) => ({ id, name, words }))]);
const ALL_CELLS = [...STATUS_CELLS, ...GLYPH_ROWS.flatMap(([, cells]) => cells)];

/** Search, colors, the status row (with "Follow tasks"), and the glyphs in rows of ten. Arrow keys move around the grid. */
function IconGrid({ icon, color, progress, onChange }: { icon: string; color: string; progress?: { done: number; total: number }; onChange: (v: Change) => void }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const follow = icon === 'progress';
  // With "Follow tasks" on, the circle the project's tasks have filled in shows as the chosen one.
  const current = follow ? STATUS_AT[quarters(progress)] : icon;
  const hits = needle ? ALL_CELLS.filter((c) => `${c.id} ${c.name} ${c.words}`.toLowerCase().includes(needle)) : [];
  // One cell is in the tab order (the chosen one, else the first); arrow keys reach the rest.
  const shown = needle ? hits : ALL_CELLS;
  const tabStop = shown.some((c) => c.id === current) ? current : shown[0]?.id;
  // On a touch screen, opening the picker starts on the chosen icon rather than raising the keyboard for search.
  const [touch] = useState(() => matchMedia('(pointer: coarse)').matches);

  const cell = (c: Cell) => (
    <button key={c.id} type="button" className="pi-cell" aria-label={c.name} title={c.name} aria-pressed={c.id === current}
      tabIndex={c.id === tabStop ? 0 : -1} data-autofocus={touch && !needle && c.id === tabStop ? '' : undefined} onClick={() => onChange({ icon: c.id })}>
      <ProjectIcon icon={c.id} color={color} size={16} />
    </button>
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const box = e.currentTarget;
    const cells = Array.from(box.querySelectorAll<HTMLElement>('.pi-cell'));
    const at = cells.indexOf(document.activeElement as HTMLElement);
    const inSearch = document.activeElement === box.querySelector('input');
    if (e.key === 'Enter' && inSearch) {
      e.preventDefault();
      if (hits[0]) onChange({ icon: hits[0].id });
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    if (inSearch && e.key === 'ArrowDown') { e.preventDefault(); cells[0]?.focus(); return; }
    if (at < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { cells[at + (e.key === 'ArrowLeft' ? -1 : 1)]?.focus(); return; }
    // Up and down go to the nearest cell in the row above or below (the status row is shorter than the others).
    const top = (el: HTMLElement) => el.getBoundingClientRect().top;
    const mid = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
    const from = cells[at]!;
    const down = e.key === 'ArrowDown';
    const other = cells.filter((c) => (down ? top(c) > top(from) + 4 : top(c) < top(from) - 4));
    if (!other.length) { if (!down) box.querySelector('input')?.focus(); return; }
    const rowTop = down ? Math.min(...other.map(top)) : Math.max(...other.map(top));
    const row = other.filter((c) => Math.abs(top(c) - rowTop) < 4);
    row.sort((a, b) => Math.abs(mid(a) - mid(from)) - Math.abs(mid(b) - mid(from)))[0]?.focus();
  };

  return (
    <div className="pi-pop" onKeyDown={onKeyDown}>
      {/* Search and colors stay put when a short window makes the grid scroll. */}
      <div className="pi-top">
        <label className="pi-search">
          <Icon d={I.search} size={14} sw={1.4} />
          <span className="sr">Search icons</span>
          <input type="text" autoComplete="off" spellCheck={false} placeholder="Search icons" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="pi-swatches" role="group" aria-label="Color">
          {SWATCHES.map((c) => (
            <button key={c} type="button" className="pi-swatch" aria-label={SWATCH_NAMES[c] ?? c} aria-pressed={c === color} title={SWATCH_NAMES[c]}
              style={{ background: c, boxShadow: c === color ? `0 0 0 2px var(--bg-raised), 0 0 0 4px ${c}` : 'none' }} onClick={() => onChange({ color: c })} />
          ))}
        </div>
      </div>
      {needle ? (
        hits.length
          ? <div className="pi-grid" role="group" aria-label="Matching icons">{hits.map(cell)}</div>
          : <p className="pi-empty">No icons match “{query.trim()}”</p>
      ) : (
        <>
          <div className="pi-section">
            <div className="pi-head">
              <span>Status</span>
              <Switch label="Follow tasks" showLabel className="pi-follow" on={follow}
                onChange={() => onChange({ icon: follow ? STATUS_AT[quarters(progress)] : 'progress' })} />
            </div>
            <div className="pi-grid" role="group" aria-label="Status">{STATUS_CELLS.map(cell)}</div>
          </div>
          {GLYPH_ROWS.map(([title, cells]) => (
            <div key={title} className="pi-section">
              <div className="pi-head">{title}</div>
              <div className="pi-grid" role="group" aria-label={title}>{cells.map(cell)}</div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
