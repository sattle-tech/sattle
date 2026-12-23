/**
 * The phone's own text reader, and the ways to a picture (scanning.ts), through
 * the app's module for them (modules/bill-scanner). Null on a phone that can't
 * read one: an Android phone without Google Play services, or an app built
 * before the module was in it. CameraView.native.tsx is the camera itself.
 */

import { requireOptionalNativeModule, type EventSubscription } from 'expo';

import type { BillPage } from './rows';
import type { BillScanner } from './scanning';

interface NativeScanner {
  /** Whether this phone can, as far as it can say without trying. */
  supported: boolean;
  prepare(): Promise<void>;
  allow(): Promise<void>;
  choose(): Promise<boolean>;
  browse(): Promise<boolean>;
  receive?(): Promise<boolean>;
  /** Android's. */
  offerShare?(offered: boolean): void;
  read(): Promise<BillPage[]>;
  addListener(event: 'onDownload', listener: (e: { done: number }) => void): EventSubscription;
}

const native = requireOptionalNativeModule<NativeScanner>('SattleBillScanner');

const scannerOf = (phone: NativeScanner): BillScanner => ({
  async prepare(onProgress) {
    const sub = onProgress && phone.addListener('onDownload', ({ done }) => onProgress(done));
    try {
      await phone.prepare();
    } finally {
      sub?.remove();
    }
  },
  allow: () => phone.allow(),
  choose: () => phone.choose(),
  browse: () => phone.browse(),
  // Asked for by name: what a native module has isn't there to be listed or taken out of it.
  ...(phone.receive ? { receive: () => phone.receive!() } : {}),
  ...(phone.offerShare ? { offerShare: (offered: boolean) => phone.offerShare!(offered) } : {}),
  read: () => phone.read(),
});

export const billScanner: BillScanner | null = native?.supported ? scannerOf(native) : null;
