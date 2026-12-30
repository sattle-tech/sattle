/**
 * Bugs, sent from Account, and feedback, from an app that still had a page for
 * it (now that's Contact us, and doesn't come through here). Someone writes
 * what happened, adds up to four screenshots, and it's kept by the API in a
 * database of its own (feedback.db) for the admin site, which can answer. The answer goes to that
 * person alone: as a popup the next time their app opens, the way the admin
 * site's messages do (messages.ts), and under what they sent, from then on.
 */

import { MESSAGE_PLATFORMS, type AppMessageView, type MessagePlatform } from './messages';

/** `feedback` still comes from apps that haven't been updated, and what they sent is still answered. */
export const FEEDBACK_KINDS = ['bug', 'feedback'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_LIMITS = {
  text: 2000,
  /** Screenshots on one report. */
  pictures: 4,
  /** Each, as the JPEG the app makes of it. In base64, with the JSON around it, that stays under 1 MB. */
  pictureBytes: 700 * 1024,
  reply: 1000,
  /** Reports from one account in 24 hours. */
  perDay: 20,
} as const;

/** What the app sends. Its screenshots follow, one at a time. */
export interface FeedbackInput {
  kind: FeedbackKind;
  text: string;
  /** Which app it was sent from, as the app says it. */
  platform?: MessagePlatform;
  appVersion?: string;
}

/** What the admin site answered. */
export interface FeedbackReply {
  id: string;
  text: string;
  createdAt: string;
  /** When the person closed it, or opened the page it's on. */
  seenAt?: string;
}

/** One report, as whoever sent it sees it. */
export interface Feedback {
  id: string;
  kind: FeedbackKind;
  text: string;
  /** How many screenshots came with it. */
  pictures: number;
  createdAt: string;
  /** Oldest first. */
  replies: FeedbackReply[];
}

/** The same, as the admin site is given it. */
export interface FeedbackReport extends Feedback {
  user: { id: string; displayName: string };
  platform?: MessagePlatform;
  appVersion?: string;
  /** The install and the session it was sent from, as in the usage record. */
  deviceId?: string;
  sessionId?: string;
  /** When the admin site marked it dealt with. */
  doneAt?: string;
}

/** A reply as the app shows it: a popup at every open until it's closed. */
export const replyMessage = (report: Pick<Feedback, 'id' | 'kind'>, reply: FeedbackReply): AppMessageView => ({
  id: reply.id,
  replyTo: report.id,
  style: 'popup',
  title: report.kind === 'bug' ? 'About the bug you reported' : 'About your feedback',
  body: reply.text,
  dismissible: true,
  dismissLabel: 'Got it',
  platforms: [...MESSAGE_PLATFORMS],
  frequency: 'until_tapped',
  priority: 0,
  live: true,
  createdAt: reply.createdAt,
  updatedAt: reply.createdAt,
});
