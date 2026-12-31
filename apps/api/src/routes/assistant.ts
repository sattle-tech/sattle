/**
 * Siri's routes, and the default group they lean on. What is said is read,
 * and answered, in ../assistant.ts and ../assistantAsk.ts: every answer is an AssistantAnswer, with
 * a sentence to say. Those come back 200 even when nothing could be done
 * (`unclear`), since Siri is to say why; a request that isn't one, or a group
 * the caller isn't in, is an error as anywhere else.
 *
 * The app's intents (apps/mobile/app-intents) call these from Swift, with the
 * account's sign-in key, so Siri can answer without opening the app. The app
 * itself calls only the default group's routes (ApiClient.setDefaultGroup).
 */

import { Hono } from 'hono';
import { z } from 'zod';

import { SUPPORTED_CURRENCIES, SattleError } from '@sattle/core';

import type { AppEnv, Ctx } from '../context';
import { addSpend, balance, settle, startGroup, undoLastSpend } from '../assistant';
import { TOPICS, ask } from '../assistantAsk';
import { parse } from '../http';
import { idempotency } from '../middleware';

const said = z.string().trim().max(500);
const name = z.string().trim().min(1).max(40);
/** As said: whole rupees, dollars, rials or sats, with a fraction if one was said. */
const amountSaid = z.number().positive().max(1e12);

const SpendBody = z.object({
  text: said.optional(),
  amount: amountSaid.optional(),
  description: z.string().trim().max(200).optional(),
  people: z.array(name).max(50).optional(),
  everyone: z.boolean().optional(),
  groupId: z.string().optional(),
  newGroup: z.boolean().optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).optional(),
  confirmed: z.boolean().optional(),
});

const UndoBody = z.object({ expenseId: z.string().optional(), confirmed: z.boolean().optional() });

const SettleBody = z.object({
  text: said.optional(),
  person: name.optional(),
  amount: amountSaid.optional(),
  direction: z.enum(['they_paid', 'i_paid']).optional(),
  groupId: z.string().optional(),
});

const GroupBody = z.object({
  text: said.optional(),
  name: z.string().trim().min(1).max(80).optional(),
  people: z.union([said, z.array(name).max(50)]).optional(),
  currency: z.enum(SUPPORTED_CURRENCIES).optional(),
});

/** One turn of a conversation: see AskRequest. */
const AskBody = z.object({
  text: said.optional(),
  hint: z.enum(['spend', 'settle', 'group', 'member']).optional(),
  topic: z.enum(TOPICS).optional(),
  carry: z.string().max(6000).optional(),
  groupId: z.string().max(80).optional(),
  newGroup: z.boolean().optional(),
  confirmed: z.boolean().optional(),
  // Zero or less is taken as nothing said, and asked again: "zero" is a thing people say.
  amount: z.number().min(-1e12).max(1e12).optional(),
  description: z.string().max(200).optional(),
  person: z.string().max(80).optional(),
  tz: z.string().max(64).optional(),
  canOpen: z.boolean().optional(),
});

const DefaultGroupBody = z.object({ groupId: z.string().nullable() });

export function assistantRoutes(ctx: Ctx) {
  const { db, repo } = ctx;
  const r = new Hono<AppEnv>();
  const once = idempotency(db);

  /** `{ groupId }`: the group a spend goes to when nothing said picks one, or null. */
  r.get('/me/default-group', (c) => c.json({ groupId: repo.defaultGroupOf(c.get('user').id) ?? null }));

  /**
   * Sets it to one of the caller's groups, or clears it with null. Answers as GET does. 400
   * invalid_input for what's between two friends: a spend that names nobody can't be meant for them.
   */
  r.put('/me/default-group', async (c) => {
    const user = c.get('user');
    const { groupId } = parse(DefaultGroupBody, await c.req.json());
    if (groupId && repo.groupForUser(groupId, user.id).pair) {
      throw new SattleError('invalid_input', 'Only a group can be your default, not what’s between you and one friend.');
    }
    repo.setDefaultGroup(user.id, groupId);
    return c.json({ groupId });
  });

  /**
   * Anything, in the speaker's own words: a spend, a payment, a group, or a
   * question about what's in Sattle. It answers, or asks for what's missing
   * and is asked again with the reply. See ask (assistantAsk.ts).
   */
  r.post('/assistant/ask', once, async (c) => c.json(ask(ctx, c.get('user').id, parse(AskBody, await c.req.json()))));

  /** "Dinner 2400 with Priya and Aman": adds it to the group that fits, and says so. See addSpend. */
  r.post('/assistant/spend', once, async (c) => c.json(addSpend(ctx, c.get('user').id, parse(SpendBody, await c.req.json()))));

  /** Takes back the last spend the caller added, once they say yes. */
  r.post('/assistant/undo-spend', once, async (c) =>
    c.json(undoLastSpend(ctx, c.get('user').id, parse(UndoBody, await c.req.json())))
  );

  /** Where the caller stands: overall, `?with=<name>`, or `?group=<id>`. Reading only. */
  r.get('/assistant/balance', (c) =>
    c.json(balance(repo, c.get('user').id, { with: c.req.query('with'), groupId: c.req.query('group') }))
  );

  /** "Priya paid me 500": marks it paid at once, as Mark as settled does. */
  r.post('/assistant/settle', once, async (c) => c.json(settle(ctx, c.get('user').id, parse(SettleBody, await c.req.json()))));

  /** "Goa trip with Priya and Aman": makes the group. */
  r.post('/assistant/group', once, async (c) => c.json(startGroup(ctx, c.get('user').id, parse(GroupBody, await c.req.json()))));

  return r;
}
