/**
 * The link Account's Donate row opens. It's set on the admin site and kept
 * by the API beside its messages (messages.db), and the app is told it with
 * them, at each open (GET /messages): so it can be changed, or taken away,
 * without a new version of the app.
 *
 * It's shown per platform because the stores don't agree on it. Google Play
 * lets an app link out to a donation page as long as whoever gives gets
 * nothing for it in the app; Apple clearly allows it only for the US App
 * Store. So the iPhone app is off until it's turned on.
 */

import type { MessagePlatform } from './messages';

export interface DonateLink {
  /** http or https. Empty while there's none, and then no app shows the row. */
  url: string;
  /** Which apps show it. */
  platforms: MessagePlatform[];
}

/** What it is until the admin site sets it. */
export const NO_DONATE_LINK: DonateLink = { url: '', platforms: ['android', 'web'] };

/** The link for an app on `platform`, or nothing when it has none to show. */
export const donateUrlFor = ({ url, platforms }: DonateLink, platform: MessagePlatform): string | undefined =>
  url && platforms.includes(platform) ? url : undefined;
