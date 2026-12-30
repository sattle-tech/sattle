/**
 * GET /rates/convert?from=OMR&to=INR → ConversionRate: what a rial is in paise
 * now, for an expense paid in rials in a group kept in rupees. The app shows
 * it before the expense is saved, and the expense keeps it (ForeignAmount), so
 * what anyone owes doesn't move with the market afterwards. A debt paid in
 * another currency goes by it too, in the app and on a group's page, which has
 * no account to ask with, so this is public.
 *   a pair no expense can have           → 400 invalid_input
 *   no source has a rate for it now      → 503 network
 */

import { Hono } from 'hono';
import { z } from 'zod';

import { SattleError, SUPPORTED_CURRENCIES, currencyWord, foreignCurrenciesFor } from '@sattle/core';

import type { AppEnv } from '../context';
import type { FxService } from '../fx';
import { parse } from '../http';

const Query = z.object({ from: z.enum(SUPPORTED_CURRENCIES), to: z.enum(SUPPORTED_CURRENCIES) });

export function rateRoutes(fx: FxService) {
  const r = new Hono<AppEnv>();

  r.get('/rates/convert', async (c) => {
    const { from, to } = parse(Query, c.req.query());
    if (!foreignCurrenciesFor(to).includes(from)) {
      throw new SattleError('invalid_input', `An expense in ${currencyWord(to)} can’t be paid in ${currencyWord(from)}.`);
    }
    const rate = await fx.convert(from, to);
    if (!rate) throw new SattleError('network', `Couldn’t get today’s rate for ${currencyWord(from)}.`);
    return c.json(rate);
  });

  return r;
}
