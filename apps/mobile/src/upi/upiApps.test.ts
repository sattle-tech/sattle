import { describe, expect, it } from 'vitest';

import appJson from '../../app.json';
import { findIphoneApps, iconLookupUrl, iphonePayLink, IPHONE_UPI_APPS, parseIcons, pickAppLine, takesLinks } from './upiApps';

const LINK = 'upi://pay?pa=priya%40okaxis&pn=Priya&am=450.00&cu=INR&tn=Sattle%20Goa';
const app = (name: string) => IPHONE_UPI_APPS.find((a) => a.name === name)!;

/** An iPhone with these schemes' apps on it. */
const phoneWith =
  (...schemes: string[]) =>
  async (url: string) =>
    schemes.some((s) => url === `${s}://`);

describe('takesLinks', () => {
  it('names CRED and Paytm, the Android apps known to take a link to a person from another app', () => {
    expect(takesLinks({ packageName: 'com.dreamplug.androidapp' })).toBe(true);
    expect(takesLinks({ packageName: 'net.one97.paytm' })).toBe(true);
  });

  it('sends no other app the link: not the ones seen refusing it, nor one nobody has tried', () => {
    const others = [
      'com.google.android.apps.nbu.paisa.user', // Google Pay
      'com.phonepe.app', // PhonePe
      'in.amazon.mShop.android.shopping', // Amazon
      'in.org.npci.upiapp', // BHIM, untried on Android
      'com.example.newupiapp',
      '',
    ];
    for (const packageName of others) {
      expect([packageName, takesLinks({ packageName })]).toEqual([packageName, false]);
    }
  });
});

describe('pickAppLine', () => {
  const taking = (name: string) => ({ name, takesLink: true });
  const byHand = (name: string) => ({ name, takesLink: false });

  it('says nothing more when every app takes the link', () => {
    expect(pickAppLine([taking('CRED'), taking('Paytm')])).toBe('Pick your UPI app.');
  });

  it('names the apps paid in by hand while they are few', () => {
    expect(pickAppLine([taking('CRED'), byHand('Google Pay')])).toBe(
      'Pick your UPI app. Google Pay opens with the UPI ID copied, to paste in.'
    );
    expect(pickAppLine([byHand('Amazon'), byHand('Google Pay'), byHand('PhonePe')])).toBe(
      'Pick your UPI app. Amazon, Google Pay and PhonePe open with the UPI ID copied, to paste in.'
    );
  });

  it('names the apps that take the link instead, on a phone with many paid in by hand', () => {
    const many = ['Amazon', 'BHIM', 'Google Pay', 'PhonePe'].map(byHand);
    expect(pickAppLine([...many, taking('Paytm')])).toBe(
      'Pick your UPI app. Paytm opens with the amount filled in. The others open with the UPI ID copied, to paste in.'
    );
    expect(pickAppLine([...many, taking('CRED'), taking('Paytm')])).toBe(
      'Pick your UPI app. CRED and Paytm open with the amount filled in. The others open with the UPI ID copied, to paste in.'
    );
  });

  it('names none when many are paid in by hand and none takes the link', () => {
    expect(pickAppLine(['Amazon', 'BHIM', 'Google Pay', 'PhonePe'].map(byHand))).toBe(
      'Pick your UPI app. It opens with the UPI ID copied, to paste in.'
    );
  });
});

describe('an iPhone’s UPI apps', () => {
  it('finds the apps whose schemes open, in the list’s order', async () => {
    const found = await findIphoneApps(phoneWith('bhim', 'phonepe', 'credpay'));
    expect(found.map(({ app, scheme }) => [app.name, scheme])).toEqual([
      ['PhonePe', 'phonepe'],
      ['CRED', 'credpay'],
      ['BHIM', 'bhim'],
    ]);
  });

  it('finds Google Pay by either of its schemes', async () => {
    expect((await findIphoneApps(phoneWith('gpay'))).map((f) => f.scheme)).toEqual(['gpay']);
    expect((await findIphoneApps(phoneWith('tez', 'gpay'))).map((f) => f.scheme)).toEqual(['tez']);
  });

  it('counts an app iOS can’t answer for as not there', async () => {
    const found = await findIphoneApps(async (url) => {
      if (url === 'paytmmp://') throw new Error('not allowed');
      return url === 'credpay://';
    });
    expect(found.map((f) => f.app.name)).toEqual(['CRED']);
  });

  it('finds YONO SBI and Navi by their own schemes only, not the generic yono:// and navi://', async () => {
    const found = await findIphoneApps(phoneWith('sbiyono', 'navipay'));
    expect(found.map(({ app, scheme }) => [app.name, scheme])).toEqual([
      ['YONO SBI', 'sbiyono'],
      ['Navi', 'navipay'],
    ]);
    expect(await findIphoneApps(phoneWith('yono', 'navi'))).toEqual([]);
  });

  it('opens an app on its own scheme, with the same payee, amount and note', () => {
    const query = LINK.slice('upi://pay'.length);
    expect(iphonePayLink(LINK, 'credpay', 'upi/pay')).toBe(`credpay://upi/pay${query}`);
    expect(iphonePayLink(LINK, 'paytmmp', 'pay')).toBe(`paytmmp://pay${query}`);
  });

  it('sends the link only to CRED, the one app seen taking it on an iPhone; the rest get the UPI ID copied', () => {
    expect(IPHONE_UPI_APPS.filter((a) => a.payPath !== null).map((a) => a.name)).toEqual(['CRED']);
    expect(app('CRED').payPath).toBe('upi/pay');
  });

  it('has every scheme it looks for named in app.json, without which iOS always answers no', () => {
    const declared: string[] = appJson.expo.ios.infoPlist.LSApplicationQueriesSchemes;
    expect(declared).toEqual(expect.arrayContaining(IPHONE_UPI_APPS.flatMap((a) => a.schemes)));
  });
});

describe('an iPhone’s UPI app icons', () => {
  it('asks Apple about every app on the list in one request, whichever are on the phone', () => {
    const url = new URL(iconLookupUrl());
    expect(url.origin + url.pathname).toBe('https://itunes.apple.com/lookup');
    expect(url.searchParams.get('id')?.split(',').map(Number)).toEqual(IPHONE_UPI_APPS.map((a) => a.appStoreId));
    expect(url.searchParams.get('country')).toBe('in');
  });

  it('reads each icon by App Store id, the large one first', () => {
    const icons = parseIcons({
      resultCount: 2,
      results: [
        { trackId: 1428580080, artworkUrl100: 'https://is1-ssl.mzstatic.com/cred/100x100bb.jpg', artworkUrl512: 'https://is1-ssl.mzstatic.com/cred/512x512bb.jpg' },
        { trackId: 1193357041, artworkUrl100: 'https://is1-ssl.mzstatic.com/gpay/100x100bb.jpg' },
      ],
    });
    expect(icons.get(1428580080)).toBe('https://is1-ssl.mzstatic.com/cred/512x512bb.jpg');
    expect(icons.get(1193357041)).toBe('https://is1-ssl.mzstatic.com/gpay/100x100bb.jpg');
  });

  it('skips what it can’t use, and reads nothing from an answer it can’t read', () => {
    const icons = parseIcons({ results: [{ trackId: 1, artworkUrl512: 'http://example.com/a.jpg' }, { trackId: '2', artworkUrl512: 'https://x/b.jpg' }, null] });
    expect(icons.size).toBe(0);
    expect(parseIcons(null).size).toBe(0);
    expect(parseIcons({ errorMessage: 'Invalid' }).size).toBe(0);
  });
});
