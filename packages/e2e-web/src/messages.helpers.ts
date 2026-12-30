/**
 * The admin site's side of messages (/admin/messages) and of the donate link
 * (/admin/donate), for the message tests: what it would send, made, and
 * cleared away after each test, since both go to everyone using the app.
 */

import { NO_DONATE_LINK, type AppMessage, type DonateLink, type MessageInput } from '@sattle/core';

import type { Api } from './api';
import { ADMIN_TOKEN } from './env';

/** A popup for the web app, shown once, that can be closed. */
export const NOTICE: MessageInput = {
  name: 'e2e notice',
  style: 'popup',
  title: 'Sattle has a new look',
  body: 'Groups now show who changed what.\nTake a look around.',
  action: { label: 'See what’s new', url: 'https://example.com/whats-new' },
  dismissible: true,
  dismissLabel: 'Later',
  platforms: ['web'],
  frequency: 'once',
  priority: 0,
  live: true,
};

export const makeMessage = (api: Api, over: Partial<MessageInput> = {}) =>
  api.call<AppMessage>('POST', '/admin/messages', { ...NOTICE, ...over }, { token: ADMIN_TOKEN });

/** What the admin site sends to change one: everything it says, with `over` in place. */
export const changeMessage = (api: Api, message: AppMessage, over: Partial<MessageInput>) =>
  api.call<AppMessage>('PUT', `/admin/messages/${message.id}`, { ...message, ...over }, { token: ADMIN_TOKEN });

export async function clearMessages(api: Api) {
  for (const m of await api.call<AppMessage[]>('GET', '/admin/messages', undefined, { token: ADMIN_TOKEN })) {
    await api.call('DELETE', `/admin/messages/${m.id}`, undefined, { token: ADMIN_TOKEN });
  }
}

export const setDonate = (api: Api, link: DonateLink) => api.call<DonateLink>('PUT', '/admin/donate', link, { token: ADMIN_TOKEN });

export const clearDonate = (api: Api) => setDonate(api, NO_DONATE_LINK);
