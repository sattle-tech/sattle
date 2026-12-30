/**
 * Messages to everyone using the app: an update to install, a small notice,
 * an ad. They are written on the admin site, kept by the API in a database
 * of their own (messages.db), and shown by the app when it opens, as a popup
 * in the middle of the screen or a banner along its top.
 *
 * Who sees one is the message's to say: which platforms (Android, iPhone,
 * the web app), which app versions (from one, below another, or exactly
 * these), and between which times. One whose button opens a screen of the
 * app goes only to apps that have that screen. The server sends each app only the ones
 * meant for it right now (showsFor). How often a device sees one is the
 * device's to keep track of, since nothing about it reaches the server: once,
 * every time the app opens, until its button is tapped, once on each version,
 * or at most once every so many hours (isDue). When more than one is due, the
 * one with the highest priority shows, newest first among equals, one popup
 * and one banner at most (pickMessages).
 *
 * An "open" is the app starting, or coming back to the front after
 * OPEN_AFTER_AWAY_MS away: a phone keeps an app running for days, and a
 * message meant for every open would otherwise be seen once a week.
 */

export const MESSAGE_PLATFORMS = ['android', 'ios', 'web'] as const;
export type MessagePlatform = (typeof MESSAGE_PLATFORMS)[number];

/** popup: a card in the middle of the screen, over everything. banner: a strip along the top, over nothing it can't be closed off. */
export const MESSAGE_STYLES = ['popup', 'banner'] as const;
export type MessageStyle = (typeof MESSAGE_STYLES)[number];

/**
 * How often one device sees it.
 *
 * once              the first time it's due, and never again
 * every_open        every time the app opens
 * until_tapped      every time the app opens, until its button is tapped
 * once_per_version  once on each app version: what's new in this one
 * interval          at most once every `intervalHours`
 */
export const MESSAGE_FREQUENCIES = ['once', 'every_open', 'until_tapped', 'once_per_version', 'interval'] as const;
export type MessageFrequency = (typeof MESSAGE_FREQUENCIES)[number];

/**
 * The app's own screens a message's button can open, by the names the app has for them (its Navigator,
 * in DemoApp.tsx, opens each). `group` to `groupSettings` are in a group, which a message to everyone
 * can't name: the app asks which one when there's more than one. A screen added to the app is added here.
 */
export const APP_SCREENS = [
  'groups',
  'newGroup',
  'join',
  'group',
  'addExpense',
  'scanBill',
  'history',
  'stats',
  'groupSettings',
  'activity',
  'account',
  'upi',
  'lightningWallet',
  'lightningAddress',
  'currencies',
  'widgets',
  'defaultGroup',
  'signInKey',
  'nostr',
  'trust',
  'faq',
  'bug',
  'contact',
  'delete',
] as const;
export type AppScreen = (typeof APP_SCREENS)[number];

/** How long the app has to have been away for coming back to count as opening it again. */
export const OPEN_AFTER_AWAY_MS = 30 * 60_000;

export const MESSAGE_LIMITS = {
  name: 80,
  title: 80,
  body: 600,
  label: 30,
  url: 500,
  /** Exact versions it can list. */
  versions: 50,
  version: 32,
  maxIntervalHours: 24 * 365,
  priority: 100,
} as const;

/**
 * The button that does something: opens a link (a store page, a web page, anything a phone can open),
 * or one of the app's own screens. Never both.
 */
export type MessageAction = { label: string; url: string; screen?: undefined } | { label: string; screen: AppScreen; url?: undefined };

/** What the admin site sends to make or change one. */
export interface MessageInput {
  /** What the admin site calls it. Never shown in the app. */
  name: string;
  style: MessageStyle;
  title: string;
  /** Plain text. Line breaks are kept. */
  body: string;
  /** https only. Drawn across the top of a popup; a banner has none. */
  imageUrl?: string;
  /** Drawn as the app's own primary button: a message's words are its own, its look is the app's. */
  action?: MessageAction;
  /** Whether it can be closed without tapping its action: off for an update that has to be made. */
  dismissible: boolean;
  /** The words on the button that closes a popup ("Later", "Got it"). A banner closes with an ×. */
  dismissLabel?: string;
  /** Never empty. */
  platforms: MessagePlatform[];
  /** Shows on this version and later. */
  versionFrom?: string;
  /** Shows on versions before this one, not on it: for an update, the version to update to. */
  versionBelow?: string;
  /** Shows on these versions only. With versionFrom or versionBelow too, a version has to pass both. */
  versions?: string[];
  frequency: MessageFrequency;
  /** For `interval`. */
  intervalHours?: number;
  /** Not before. ISO 8601. */
  startsAt?: string;
  /** Not from. ISO 8601. */
  endsAt?: string;
  /** Higher shows first when more than one is due. 0 unless set. */
  priority: number;
  /** Off: kept, but sent to nobody. */
  live: boolean;
}

export interface AppMessage extends MessageInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** What the app is sent: everything but the admin site's own name for it. */
export type AppMessageView = Omit<AppMessage, 'name'> & {
  /** Set on an answer to something this person reported: the report's id (feedback.ts). Theirs alone, so it's never kept on the device. */
  replyTo?: string;
};

export const toMessageView = ({ name: _, ...view }: AppMessage): AppMessageView => view;

/** A version as numbers, "1.10.2" → [1, 10, 2]. Anything after a "-" or "+" (a pre-release, a build) is left off. Null for what isn't one. */
export function parseVersion(text: string): number[] | null {
  const core = text.trim().replace(/^v/i, '').split(/[-+]/)[0] ?? '';
  if (!/^\d+(\.\d+){0,3}$/.test(core)) return null;
  return core.split('.').map(Number);
}

/** Below 0 when a comes before b, 0 when they're the same version ("1.2" is "1.2.0"), above 0 after. Unreadable versions sort first. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Whether an app on `version` is one the message is for. A message that says
 * nothing about versions is for every one; one that does is for none of an
 * app that doesn't say its own.
 */
export function versionMatches(
  message: Pick<MessageInput, 'versionFrom' | 'versionBelow' | 'versions'>,
  version: string | undefined
): boolean {
  const { versionFrom, versionBelow, versions } = message;
  if (!versionFrom && !versionBelow && !versions?.length) return true;
  if (!version || !parseVersion(version)) return false;
  if (versionFrom && compareVersions(version, versionFrom) < 0) return false;
  if (versionBelow && compareVersions(version, versionBelow) >= 0) return false;
  if (versions?.length && !versions.some((v) => compareVersions(version, v) === 0)) return false;
  return true;
}

export interface MessageAudience {
  platform: MessagePlatform;
  /** The app's version, as it says it. */
  version?: string;
  /** The screens it can open, as it says them. An app from before a button could open one says nothing. */
  screens?: readonly string[];
  now: number;
}

/**
 * Whether a message goes to this app now: it's live, for its platform and version, and inside its times,
 * and its button leads somewhere the app has. An older app, or a browser, which can't scan a bill, would
 * otherwise put up a button that does nothing.
 */
export function showsFor(
  message: Pick<MessageInput, 'live' | 'platforms' | 'versionFrom' | 'versionBelow' | 'versions' | 'startsAt' | 'endsAt' | 'action'>,
  { platform, version, screens, now }: MessageAudience
): boolean {
  if (!message.live || !message.platforms.includes(platform)) return false;
  if (message.startsAt && Date.parse(message.startsAt) > now) return false;
  if (message.endsAt && Date.parse(message.endsAt) <= now) return false;
  if (message.action?.screen && !screens?.includes(message.action.screen)) return false;
  return versionMatches(message, version);
}

/** What one device remembers of one message. */
export interface MessageSeen {
  /** When it was last put on screen. */
  lastShownAt?: number;
  /** How many times it has been put on screen. */
  shows: number;
  /** The app versions it has been shown on. */
  versions: string[];
  /** When its action button was tapped, if it has been. */
  tappedAt?: number;
}

export const NOT_SEEN: MessageSeen = { shows: 0, versions: [] };

/** Whether it's time to show it again on this device, at an open, going by how often it's meant to show. */
export function isDue(
  message: Pick<MessageInput, 'frequency' | 'intervalHours'>,
  seen: MessageSeen = NOT_SEEN,
  { version, now }: { version?: string; now: number }
): boolean {
  switch (message.frequency) {
    case 'once':
      return seen.shows === 0;
    case 'every_open':
      return true;
    case 'until_tapped':
      return seen.tappedAt === undefined;
    case 'once_per_version':
      return !seen.versions.includes(version ?? '');
    case 'interval':
      return seen.lastShownAt === undefined || now - seen.lastShownAt >= (message.intervalHours ?? 24) * 3_600_000;
  }
}

/** Highest priority first; among equals, the one changed last. */
const firstToShow = (a: AppMessageView, b: AppMessageView) =>
  b.priority - a.priority || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);

/**
 * What to show at an open: the first due popup and the first due banner,
 * among those for this app now. One of each at most, so a forced update is
 * never queued behind a notice. An answer to this person (replyTo) goes
 * before what everyone is sent, whatever its priority, since a popup shown
 * at every open would otherwise keep it from ever coming up. Only one that
 * can't be closed, like a forced update, goes before an answer.
 */
export function pickMessages(
  messages: readonly AppMessageView[],
  seen: Readonly<Record<string, MessageSeen>>,
  audience: MessageAudience
): { popup?: AppMessageView; banner?: AppMessageView } {
  const due = messages
    .filter((m) => showsFor(m, audience) && isDue(m, seen[m.id], audience))
    .sort(firstToShow);
  const popups = due.filter((m) => m.style === 'popup');
  const reply = popups.find((m) => m.replyTo);
  const forEveryone = popups.find((m) => !m.replyTo);
  return {
    popup: reply && forEveryone?.dismissible !== false ? reply : forEveryone,
    banner: due.find((m) => m.style === 'banner'),
  };
}

/** What a device remembers after putting a message on screen. */
export function noteShown(seen: MessageSeen = NOT_SEEN, { version, now }: { version?: string; now: number }): MessageSeen {
  return {
    ...seen,
    lastShownAt: now,
    shows: seen.shows + 1,
    versions: version && !seen.versions.includes(version) ? [...seen.versions, version].slice(-20) : seen.versions,
  };
}

/** What a device remembers after its action is tapped. */
export const noteTapped = (seen: MessageSeen = NOT_SEEN, now: number): MessageSeen => ({ ...seen, tappedAt: now });
