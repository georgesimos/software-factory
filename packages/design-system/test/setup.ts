import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

if (typeof window !== 'undefined') {
  // jsdom has no modal dialogs or scrollIntoView; mimic the parts the components rely on.
  const proto = HTMLDialogElement.prototype;
  proto.showModal ??= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  proto.close ??= function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
  Element.prototype.scrollIntoView ??= function () {};
  // Node 25+ has its own localStorage (undefined without --localstorage-file), and vitest keeps a global Node already has over jsdom's
  const dom = (globalThis as { jsdom?: { window: Window } }).jsdom;
  for (const k of ['localStorage', 'sessionStorage'] as const) if (!globalThis[k] && dom) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true });
}
