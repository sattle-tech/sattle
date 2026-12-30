import { describe, expect, it } from 'vitest';

import {
  NEVER_SAID,
  RUPEES_ONLY,
  onlyIn,
  parseCurrencyPrefs,
  serializeCurrencyPrefs,
  showsNostr,
  startNewGroupsIn,
  toggleCurrency,
  turnsOnToGetPaid,
  type CurrencyPrefs,
} from './currencyPrefs';

const rupees: CurrencyPrefs = { uses: ['INR'], newGroups: 'INR' };
const dollars: CurrencyPrefs = { uses: ['USD'], newGroups: 'USD' };
const bitcoin: CurrencyPrefs = { uses: ['BTC'], newGroups: 'BTC' };
const rupeesAndBitcoin: CurrencyPrefs = { uses: ['INR', 'BTC'], newGroups: 'INR' };

describe('NEVER_SAID', () => {
  it('is where a device that never said is: all but rials, with new groups in rupees', () => {
    expect(NEVER_SAID).toEqual({ uses: ['INR', 'USD', 'BTC'], newGroups: 'INR' });
  });
});

describe('RUPEES_ONLY', () => {
  it('is what the first screen starts with: rupees, and the others a tap away', () => {
    expect(RUPEES_ONLY).toEqual(rupees);
    expect(toggleCurrency(RUPEES_ONLY, 'BTC')).toEqual(rupeesAndBitcoin);
    expect(toggleCurrency(toggleCurrency(RUPEES_ONLY, 'BTC'), 'USD')).toEqual(NEVER_SAID);
  });
});

describe('onlyIn', () => {
  it('is the one currency a group from a link is kept in', () => {
    expect(onlyIn('INR')).toEqual(rupees);
    expect(onlyIn('USD')).toEqual(dollars);
    expect(onlyIn('OMR')).toEqual({ uses: ['OMR'], newGroups: 'OMR' });
    expect(onlyIn('BTC')).toEqual(bitcoin);
  });

  it('is nothing for a currency the app doesn’t offer', () => {
    expect(onlyIn('EUR')).toBeNull();
  });
});

describe('showsNostr', () => {
  it('goes with bitcoin', () => {
    expect(showsNostr(NEVER_SAID)).toBe(true);
    expect(showsNostr(bitcoin)).toBe(true);
    expect(showsNostr(rupees)).toBe(false);
    expect(showsNostr(dollars)).toBe(false);
    expect(showsNostr({ uses: ['INR', 'USD'], newGroups: 'USD' })).toBe(false);
  });
});

describe('toggleCurrency', () => {
  it('turns one off, leaving new groups in the other', () => {
    expect(toggleCurrency(rupeesAndBitcoin, 'BTC')).toEqual(rupees);
    expect(toggleCurrency(rupeesAndBitcoin, 'INR')).toEqual(bitcoin);
    expect(toggleCurrency(NEVER_SAID, 'USD')).toEqual(rupeesAndBitcoin);
  });

  it('swaps rupees for dollars on the first screen, with new groups in dollars', () => {
    expect(toggleCurrency(toggleCurrency(RUPEES_ONLY, 'USD'), 'INR')).toEqual(dollars);
    expect(toggleCurrency(RUPEES_ONLY, 'USD')).toEqual({ uses: ['INR', 'USD'], newGroups: 'INR' });
  });

  it('keeps what new groups start in when a second currency is added', () => {
    expect(toggleCurrency(bitcoin, 'INR')).toEqual({ uses: ['INR', 'BTC'], newGroups: 'BTC' });
    expect(toggleCurrency(rupees, 'BTC')).toEqual({ uses: ['INR', 'BTC'], newGroups: 'INR' });
  });

  it('moves new groups off a currency that was turned off', () => {
    expect(toggleCurrency({ uses: ['INR', 'BTC'], newGroups: 'BTC' }, 'BTC')).toEqual(rupees);
    expect(toggleCurrency({ uses: ['INR', 'BTC'], newGroups: 'BTC' }, 'INR')).toEqual(bitcoin);
  });

  it('won’t turn off the last one: a group has to be kept in something', () => {
    expect(toggleCurrency(rupees, 'INR')).toEqual(rupees);
    expect(toggleCurrency(dollars, 'USD')).toEqual(dollars);
    expect(toggleCurrency(bitcoin, 'BTC')).toEqual(bitcoin);
  });
});

describe('turnsOnToGetPaid', () => {
  it('turns bitcoin on in a group kept in it, for someone who doesn’t use it', () => {
    expect(turnsOnToGetPaid('BTC', rupees)).toBe('BTC');
    expect(turnsOnToGetPaid('BTC', dollars)).toBe('BTC');
    expect(turnsOnToGetPaid('BTC', bitcoin)).toBeNull();
  });

  it('turns rupees on in a rupee group for someone who uses neither rupees nor bitcoin', () => {
    expect(turnsOnToGetPaid('INR', dollars)).toBe('INR');
    // Bitcoin already pays them there, over Lightning, and rupees already show UPI.
    expect(turnsOnToGetPaid('INR', { uses: ['USD', 'BTC'], newGroups: 'USD' })).toBeNull();
    expect(turnsOnToGetPaid('INR', rupees)).toBeNull();
  });

  it('turns nothing on in a dollar group: there is nothing to set up', () => {
    expect(turnsOnToGetPaid('USD', rupees)).toBeNull();
    expect(turnsOnToGetPaid('USD', bitcoin)).toBeNull();
  });
});

describe('startNewGroupsIn', () => {
  it('picks between the currencies they use', () => {
    expect(startNewGroupsIn(NEVER_SAID, 'BTC')).toEqual({ uses: ['INR', 'USD', 'BTC'], newGroups: 'BTC' });
    expect(startNewGroupsIn(NEVER_SAID, 'USD')).toEqual({ uses: ['INR', 'USD', 'BTC'], newGroups: 'USD' });
  });

  it('won’t start groups in a currency they don’t use', () => {
    expect(startNewGroupsIn(rupees, 'BTC')).toEqual(rupees);
  });
});

describe('parseCurrencyPrefs', () => {
  it('reads back what was saved', () => {
    for (const prefs of [rupees, dollars, bitcoin, NEVER_SAID, { uses: ['INR', 'BTC'], newGroups: 'BTC' }] as CurrencyPrefs[]) {
      expect(parseCurrencyPrefs(serializeCurrencyPrefs(prefs))).toEqual(prefs);
    }
  });

  it('is nothing when nothing usable was saved, which leaves them with every currency', () => {
    expect(parseCurrencyPrefs(null)).toBeNull();
    expect(parseCurrencyPrefs('')).toBeNull();
    expect(parseCurrencyPrefs('not json')).toBeNull();
    expect(parseCurrencyPrefs('"INR"')).toBeNull();
    expect(parseCurrencyPrefs('{"uses":"INR"}')).toBeNull();
    expect(parseCurrencyPrefs('{"uses":[],"newGroups":"INR"}')).toBeNull();
    expect(parseCurrencyPrefs('{"uses":["EUR"],"newGroups":"EUR"}')).toBeNull();
  });

  it('drops a currency the app doesn’t offer and keeps the rest in the app’s order', () => {
    expect(parseCurrencyPrefs('{"uses":["BTC","EUR","INR","BTC"],"newGroups":"EUR"}')).toEqual(rupeesAndBitcoin);
    expect(parseCurrencyPrefs('{"uses":["BTC","USD","INR"],"newGroups":"USD"}')).toEqual({
      uses: ['INR', 'USD', 'BTC'],
      newGroups: 'USD',
    });
  });

  it('starts new groups in a currency they use when the saved one isn’t', () => {
    expect(parseCurrencyPrefs('{"uses":["BTC"],"newGroups":"INR"}')).toEqual(bitcoin);
    expect(parseCurrencyPrefs('{"uses":["BTC"]}')).toEqual(bitcoin);
  });
});
