import { describe, expect, it } from 'vitest';

import { canChangeExpense, whoCanChangeExpense } from './expenseRules';

describe('canChangeExpense', () => {
  it('is the payer’s call once they have joined', () => {
    expect(canChangeExpense({ claimedByUserId: 'u-riya' }, 'u-riya')).toBe(true);
    expect(canChangeExpense({ claimedByUserId: 'u-riya' }, 'u-kabir')).toBe(false);
  });

  it('is whoever added it’s call too, on any of their devices', () => {
    const riya = { claimedByUserId: 'u-riya' };
    expect(canChangeExpense(riya, 'u-kabir', { claimedByUserId: 'u-kabir' })).toBe(true);
    expect(canChangeExpense(riya, 'u-kabir-phone', { claimedByUserId: 'u-kabir', alsoHeldBy: ['u-kabir-phone'] })).toBe(true);
    expect(canChangeExpense(riya, 'u-om', { claimedByUserId: 'u-kabir' })).toBe(false);
    // Someone who added it and has since left the group is a name, not an account.
    expect(canChangeExpense(riya, 'u-kabir', {})).toBe(false);
  });

  it('is anyone’s call when a ghost paid, since there is nobody to ask', () => {
    expect(canChangeExpense({}, 'u-kabir')).toBe(true);
    expect(canChangeExpense(undefined, 'u-kabir')).toBe(true);
  });
});

describe('whoCanChangeExpense', () => {
  const riya = { id: 'm-riya', displayName: 'Riya', claimedByUserId: 'u-riya' };
  const kabir = { id: 'm-kabir', displayName: 'Kabir', claimedByUserId: 'u-kabir' };

  it('names the payer, and whoever added it when that was someone else', () => {
    expect(whoCanChangeExpense(riya)).toBe('Only Riya can change this, because they paid it.');
    expect(whoCanChangeExpense(riya, riya)).toBe('Only Riya can change this, because they paid it.');
    expect(whoCanChangeExpense(riya, kabir, 'edit')).toBe('Only Riya, who paid it, or Kabir, who added it, can edit this.');
  });

  it('leaves out an adder who has left the group', () => {
    expect(whoCanChangeExpense(riya, { id: 'm-kabir', displayName: 'Kabir' })).toBe('Only Riya can change this, because they paid it.');
  });
});
