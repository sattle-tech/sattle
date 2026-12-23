/**
 * A group's invite on a picture: the QR code that Add people shows, which says
 * the group's link (ui/GroupDetailScreen.tsx). The camera that scans bills takes
 * one too.
 *
 * A bill can have a QR code of its own, to pay it by UPI or to look its invoice
 * up. So only a link to a group, on a site of the app's own, is an invite.
 *
 * Nothing here imports React Native, so it runs under vitest.
 */

import { parseSharedLink } from '@sattle/core';

import appJson from '../../app.json';
import type { BillPage } from './rows';

/** Which group, and which of its two pages the link is to. */
export type Invite = NonNullable<ReturnType<typeof parseSharedLink>>;

/** The sites that a phone opens the app for. */
const SITES = appJson.expo.ios.associatedDomains.map((domain) => domain.replace('applinks:', 'https://'));

/** The first invite on these pictures, or null. `here` is the site this app makes its own links to. */
export function inviteOn(pages: readonly BillPage[], here: string): Invite | null {
  const ours = pages.flatMap((p) => p.codes ?? []).filter((code) => [here, ...SITES].some((site) => code.trim().startsWith(`${site}/`)));
  return ours.map(parseSharedLink).find((link) => link !== null) ?? null;
}
