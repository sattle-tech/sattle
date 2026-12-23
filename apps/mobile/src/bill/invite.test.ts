import { describe, expect, it } from 'vitest';

import { inviteOn } from './invite';

const HERE = 'http://localhost:8081';
const page = (...codes: string[]) => ({ lines: [], codes });

describe('An invite on a picture', () => {
  it('is a group’s link, on this app’s site or one that phones open it for', () => {
    expect(inviteOn([page(`${HERE}/g/abcdefgh`)], HERE)).toEqual({ page: 'group', token: 'abcdefgh' });
    expect(inviteOn([page('https://sattle.tech/g/Ab_c-123')], HERE)).toEqual({ page: 'group', token: 'Ab_c-123' });
    expect(inviteOn([page('https://sattle.tech/join/Ab_c-123')], HERE)).toEqual({ page: 'join', token: 'Ab_c-123' });
  });

  it('is found among the other codes, and on any of the pictures', () => {
    const upi = 'upi://pay?pa=mess@upi&pn=Lakeside%20Mess&am=450.00';
    expect(inviteOn([page(upi), { lines: [] }, page(upi, `${HERE}/g/abcdefgh`)], HERE)?.token).toBe('abcdefgh');
  });

  it('isn’t what a bill’s own code says', () => {
    for (const code of [
      'upi://pay?pa=mess@upi&pn=Lakeside%20Mess&am=450.00',
      // Another site's link that happens to look like one, and one that only starts like the app's.
      'https://example.test/g/abcdefgh',
      'https://sattle.tech.example.test/g/abcdefgh',
      // The app's site, but not a group.
      'https://sattle.tech/s/abcdefgh',
      'https://sattle.tech/privacy',
      'eyJhbGciOiJSUzI1NiJ9.eyJkYXRhIjoiMjlBQkNERTEyMzRGMVo1In0/g/abcdefgh',
      '',
    ]) {
      expect(inviteOn([page(code)], HERE), code).toBeNull();
    }
    expect(inviteOn([{ lines: [] }], HERE)).toBeNull();
    expect(inviteOn([], HERE)).toBeNull();
  });
});
