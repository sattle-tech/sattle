/**
 * The links a phone opens the app with while it's running, and the one it was
 * started with. A browser has no widgets to send any: nothing. The phone's is
 * opened.native.ts.
 *
 * The app built for the browser tests, and no other, takes stand-ins from the
 * page (packages/e2e-web/src/widgets.ts).
 */

export function watchOpened(open: (url: string) => void): () => void {
  if (process.env.EXPO_PUBLIC_E2E !== 'true') return () => {};
  const { sattleOpenedWith } = globalThis as { sattleOpenedWith?: string };
  if (sattleOpenedWith) open(sattleOpenedWith);
  const opened = (event: Event) => open((event as CustomEvent<string>).detail);
  window.addEventListener('sattle-opened', opened);
  return () => window.removeEventListener('sattle-opened', opened);
}
