// The web app imports this file: it must not import anything with runtime code (zod, kysely).

/**
 * Project icons: line glyphs, status circles picked by hand (backlog, todo, progress-25/50/75, done), and 'progress',
 * a circle that fills in quarters as the project's top-level tasks get done.
 */
export const PROJECT_ICONS = [
  'pen', 'doc', 'book', 'quote', 'slides', 'image', 'camera', 'video', 'mic', 'palette',
  'megaphone', 'mail', 'chat', 'hash', 'globe', 'link', 'rss', 'share', 'bell', 'phone',
  'rocket', 'target', 'flag', 'star', 'trophy', 'gift', 'tag', 'bolt', 'funnel', 'magnet',
  'chart', 'pie', 'trend', 'search', 'bulb', 'flask', 'eye', 'clipboard', 'compass', 'map',
  'bot', 'sparkles', 'code', 'sliders', 'inbox', 'folder', 'box', 'checklist', 'calendar', 'clock',
  'users', 'user', 'heart', 'headset', 'building', 'briefcase', 'cart', 'coin', 'card', 'pin',
  'backlog', 'todo', 'progress-25', 'progress-50', 'progress-75', 'done', 'progress',
] as const;

export type ProjectIcon = (typeof PROJECT_ICONS)[number];

/** First match wins, so more specific words come before broader ones. */
const ICON_WORDS: [RegExp, ProjectIcon][] = [
  [/podcast|audio|interview/i, 'mic'],
  [/linkedin|twitter|instagram|tiktok|threads|hashtag|\bx\b/i, 'hash'],
  [/blog|post|article|writ|copy/i, 'pen'],
  [/newsletter|e-?mail|mail|drip|nurture/i, 'mail'],
  [/launch|release|ship/i, 'rocket'],
  [/social/i, 'megaphone'],
  [/video|youtube|reel|film/i, 'video'],
  [/photo|shoot/i, 'camera'],
  [/brand/i, 'palette'],
  [/image|design|graphic|visual|creative/i, 'image'],
  [/deck|slides|presentation|pitch/i, 'slides'],
  [/testimonial|review|quote|press|\bpr\b/i, 'quote'],
  [/survey|audit|poll/i, 'clipboard'],
  [/doc|report|whitepaper|case stud|brief/i, 'doc'],
  [/\ba\/?b\b|experiment|\btests?\b/i, 'flask'],
  [/analytic|metric|data|kpi|dashboard/i, 'chart'],
  [/seo|keyword|search/i, 'search'],
  [/event|webinar|conference|calendar|meetup/i, 'calendar'],
  [/web|site|landing/i, 'globe'],
  [/award|contest|competition/i, 'trophy'],
  [/giveaway|referral|promo|holiday|gift/i, 'gift'],
  [/pric|discount|offer|coupon/i, 'tag'],
  [/lead|inbound|magnet/i, 'magnet'],
  [/funnel|conversion|\bcro\b/i, 'funnel'],
  [/\bads?\b|paid|growth|acquisition|ppc/i, 'target'],
  [/partner|b2b|\babm\b|enterprise/i, 'building'],
  [/support|help ?desk|service/i, 'headset'],
  [/sales|hiring|recruit|career|\bjobs?\b/i, 'briefcase'],
  [/community|customer|team|ambassador|influencer/i, 'users'],
  [/persona/i, 'user'],
  [/budget|finance|revenue|spend/i, 'coin'],
  [/billing|payment|subscription/i, 'card'],
  [/local|location|venue/i, 'pin'],
  [/guide|ebook|course|book|playbook/i, 'book'],
  [/competitor|monitor|listening|awareness/i, 'eye'],
  [/strategy|positioning/i, 'compass'],
  [/roadmap|journey/i, 'map'],
  [/idea|research|insight|brainstorm/i, 'bulb'],
  [/agent|automation|\bbots?\b/i, 'bot'],
  [/\bai\b|generat/i, 'sparkles'],
  [/dev|code|engineer|api/i, 'code'],
  [/\bops\b|operations|tooling/i, 'sliders'],
  [/asset|archive|library/i, 'folder'],
  [/product|package/i, 'box'],
  [/request|intake|triage/i, 'inbox'],
  [/checklist|onboarding|process/i, 'checklist'],
  [/deadline|recurring|weekly|monthly/i, 'clock'],
  [/notification|push|alert/i, 'bell'],
  [/mobile|sms|\bapp\b/i, 'phone'],
  [/backlink|outreach|link/i, 'link'],
  [/rss|feed|syndicat/i, 'rss'],
  [/shop|store|commerce/i, 'cart'],
  [/chat|comment|message|forum|discord|slack/i, 'chat'],
  [/quick win|sprint/i, 'bolt'],
  [/feature|favorite/i, 'star'],
];

/** A glyph that fits the project's name, for projects that have none. */
export function suggestProjectIcon(name: string): ProjectIcon {
  return ICON_WORDS.find(([re]) => re.test(name))?.[1] ?? 'flag';
}
