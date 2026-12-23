import { describe, expect, it } from 'vitest';

import { noCameraOf, noCameraWords, stopOf, stopWords, type NoCamera, type Stop } from './scanning';

const thrown = (code: string) => Object.assign(new Error('x'), { code });
/** What says nothing of why. */
const ODD = [new Error('x'), thrown('ERR_SCAN_FAILED'), null, undefined, 'x', { code: 7 }];

describe('why there’s no bill, or no camera', () => {
  it('is known from the code on what the phone threw', () => {
    expect(stopOf(thrown('ERR_SCANNER_NOT_READY'))).toBe('offline');
    expect(stopOf(thrown('ERR_BILL_FILE'))).toBe('file');
    expect(stopOf(thrown('ERR_SCANNER_UNSUPPORTED'))).toBe('unsupported');
    expect(noCameraOf(thrown('ERR_CAMERA_OFF'))).toBe('off');
    expect(noCameraOf(thrown('ERR_CAMERA_RESTRICTED'))).toBe('restricted');
    expect(noCameraOf({ code: 'ERR_NO_CAMERA' })).toBe('none');
  });

  it('is only that it didn’t work for anything else', () => {
    for (const e of ODD) {
      expect(stopOf(e)).toBe('failed');
      expect(noCameraOf(e)).toBe('failed');
    }
  });
});

describe('what’s said', () => {
  const stops: Stop[] = ['offline', 'unsupported', 'file', 'nothing', 'failed'];
  const cameras: NoCamera[] = ['off', 'restricted', 'none', 'failed'];

  it('is something for each, with nothing to try where trying won’t help', () => {
    for (const why of stops) expect(stopWords(why).title, why).not.toBe('');
    for (const why of cameras) expect(noCameraWords(why, 'bill', false).title, why).not.toBe('');
    expect(stops.filter((why) => stopWords(why).action === null)).toEqual(['unsupported']);
    expect(cameras.filter((why) => noCameraWords(why, 'bill', false).action === null)).toEqual(['restricted', 'none']);
  });

  it('is that Settings starts the app again only when there’s something to lose', () => {
    expect(noCameraWords('off', 'bill', false).body).toBe('Turn it on in Settings, or choose a photo or a file.');
    expect(noCameraWords('off', 'bill', true).body).toContain('save what you have');
  });

  it('has a way to do without for an invite too, and it isn’t typing items in or a file', () => {
    const said = [...stops.map((why) => stopWords(why, 'invite')), ...cameras.map((why) => noCameraWords(why, 'invite', false))];
    for (const { title, body } of said) expect(`${title} ${body}`).not.toMatch(/\bbills?\b|\bitems\b|\bfile\b/);
  });

  it('has the camera to try next for a bill that was shared', () => {
    expect(stopWords('nothing', 'shared').action).toBe('Scan the bill');
    expect(stopWords('file', 'shared').action).toBe('Scan the bill');
  });
});
