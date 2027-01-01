/**
 * What Siri can pick from: the account's groups, and the people in them by
 * name (app-intents/SattleEntities.swift reads both). Built from what the app
 * already has (SyncView), so publishing them costs nothing to ask for.
 *
 * What's between the user and one friend (Group.pair) is never a group here
 * either: Siri knows it by the friend's name.
 */

import { groupDebts, isHeldBy, type Debt, type GroupSnapshot, type SyncView } from '@sattle/core';
import { JUST_YOU_TWO, ordinaryGroups, shownGroups } from '../data/friends';

/** One record of a catalog, as expo-app-intents takes it. */
export interface CatalogEntry {
  id: string;
  title: string;
  subtitle?: string;
  synonyms?: string[];
}

/** Lower case, no accents, words only: how two names are compared, here and on the server (assistant.ts). */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** "Priya, Aman and Om", and "and 3 more" past three. */
function namesOf(names: string[]): string {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

const othersIn = (g: GroupSnapshot, userId: string) => g.members.filter((m) => !isHeldBy(m, userId));

export function catalogsOf(view: SyncView): { groups: CatalogEntry[]; people: CatalogEntry[] } {
  const userId = view.user.id;
  const groups = ordinaryGroups(view).map((g): CatalogEntry => {
    const others = othersIn(g, userId);
    const withWhom = others.length ? `With ${namesOf(others.map((m) => m.displayName))}` : 'Only you';
    return {
      id: g.group.id,
      title: g.group.name,
      subtitle: g.group.id === view.defaultGroupId ? `Default group · ${withWhom}` : withWhom,
    };
  });

  // Priya in two groups is one Priya to the person speaking, and to the server, which finds her by name.
  const people = new Map<string, { title: string; groups: string[] }>();
  for (const g of shownGroups(view)) {
    for (const m of othersIn(g, userId)) {
      const id = fold(m.displayName);
      if (!id) continue;
      const p = people.get(id) ?? { title: m.displayName.trim(), groups: [] };
      if (!g.group.pair && !p.groups.includes(g.group.name)) p.groups.push(g.group.name);
      people.set(id, p);
    }
  }
  return {
    groups,
    people: [...people].map(([id, p]) => {
      const first = p.title.split(/\s+/)[0];
      return {
        id,
        title: p.title,
        // Someone in no group with the user is one they only share spends with.
        subtitle: p.groups.length > 0 ? `In ${namesOf(p.groups)}` : JUST_YOU_TWO,
        ...(first !== p.title ? { synonyms: [first] } : {}),
      };
    }),
  };
}

/** What Pay opens on: the biggest of the user's debts to someone of that name, with the group it's in. */
export function debtToPay(view: SyncView, name: string): { snapshot: GroupSnapshot; debt: Debt } | undefined {
  const said = fold(name);
  const userId = view.user.id;
  let best: { snapshot: GroupSnapshot; debt: Debt } | undefined;
  for (const snapshot of shownGroups(view)) {
    const me = snapshot.members.find((m) => isHeldBy(m, userId));
    if (!me) continue;
    for (const debt of groupDebts(snapshot.group, snapshot.expenses, snapshot.settlements)) {
      if (debt.fromMemberId !== me.id) continue;
      const to = snapshot.members.find((m) => m.id === debt.toMemberId);
      if (!to || fold(to.displayName) !== said) continue;
      if (!best || debt.amount > best.debt.amount) best = { snapshot, debt };
    }
  }
  return best;
}
