import type { Page } from '@playwright/test';

import { API_URL } from './env';

/**
 * An expense is dated when it's added, so a group that has been going for
 * months has to be made to look it: the dates are changed on their way to the app.
 */
export async function dated(page: Page, dates: Map<string, string>) {
  const fix = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fix);
    if (!value || typeof value !== 'object') return value;
    const all = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fix(v)]));
    const at = dates.get(all.id as string);
    return at ? { ...all, createdAt: at } : all;
  };
  await page.route(
    (url) => url.href.startsWith(`${API_URL}/sync`),
    async (route) => {
      const response = await route.fetch();
      // Nothing new since the last one is a 304, with nothing in it.
      await route.fulfill(response.status() === 200 ? { response, json: fix(await response.json()) } : { response });
    }
  );
}
