import { Platform } from 'react-native';
import app from '../../app.json';

// Production web builds send crashes to the portfolio site's collector. Fire-and-forget:
// no-cors + text/plain keeps it a simple request (no preflight), keepalive lets it outlive
// a page that is closing, and every failure is swallowed.
const ENDPOINT = 'https://timothy-borja.pages.dev/api/report/error';
const APP = 'abot';
const sent = new Set<string>();

function toError(value: unknown): { message: string; stack: string } {
  if (value instanceof Error) return { message: value.message || value.name, stack: value.stack ?? '' };
  if (typeof value === 'string') return { message: value, stack: '' };
  try {
    return { message: JSON.stringify(value) ?? String(value), stack: '' };
  } catch {
    return { message: String(value), stack: '' };
  }
}

function enabled(): boolean {
  return Platform.OS === 'web' && !__DEV__ && typeof window !== 'undefined' && typeof fetch === 'function';
}

/** Report an error once per page load (same message + stack is sent only the first time). */
export function reportError(value: unknown): void {
  if (!enabled()) return;
  try {
    const { message, stack } = toError(value);
    const key = `${message}\n${stack}`;
    if (sent.has(key)) return;
    sent.add(key);
    const body = JSON.stringify({
      app: APP,
      message: message.slice(0, 500),
      stack: stack.slice(0, 3000),
      url: window.location.href.slice(0, 500),
      ua: navigator.userAgent.slice(0, 300),
      release: app.expo.version,
    });
    fetch(ENDPOINT, { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'content-type': 'text/plain' }, body }).catch(() => {});
  } catch {
    // Reporting must never throw.
  }
}

let installed = false;

/** Catch errors that never reach a React error boundary. Safe to call more than once. */
export function installErrorReporting(): void {
  if (installed || !enabled()) return;
  installed = true;
  window.addEventListener('error', (e) => reportError(e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
}
