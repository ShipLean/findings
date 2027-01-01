import { LIBRARY } from './version.js';
import type { Tags } from './wire.js';

export interface StartOptions {
  app: string;
  person: string | number;
  collector?: string;
}

const COLLECTOR = 'https://shiplean.app/v1/findings';
const WAIT = 10_000; // ms: from the first waiting event to the send, and how long a send may take
const FIRST_PAUSE = 60_000; // after a failure, doubled each time
const LONGEST_PAUSE = 3_600_000;
const MAX_EVENTS = 50;
const MAX_CHARS = 400; // 50 events of 400 characters, 3 bytes each at most, stay under the 64 KiB of keepalive
const NAME = /^[a-z\d][\w.:/-]{0,99}$/i;

// Each event is kept as finished JSON: one that can't be written never gets in, and can't block the ones behind it.
const queue: string[] = [];
let app: string;
let collector: string;
let person: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let pause: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let warned = false;

function drop(why: string): void {
  try {
    if (!warned) console.warn(`findings: event dropped: ${why}`);
    warned = true;
  } catch {}
}

function schedule(): void {
  if (person !== undefined && queue.length && !timer && !pause) timer = setTimeout(send, WAIT);
}

function send(): void {
  try {
    clearTimeout(timer);
    timer = undefined;
    if (person === undefined || !queue.length) return;
    const head = JSON.stringify({ app, library: LIBRARY, person, sent: Date.now() });
    fetch(collector, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' }, // no preflight
      body: `${head.slice(0, -1)},"events":[${queue.splice(0)}]}`,
      keepalive: true, // finishes after the page is gone
      credentials: 'omit', // no cookies
      signal: AbortSignal.timeout?.(WAIT),
    }).then(
      (response) => settle(response?.status === 204),
      () => settle(false),
    );
  } catch {
    settle(false); // an app that replaced fetch with something that throws
  }
}

/** A failed batch is gone. What waits, and what comes after, is held until the pause ends. */
function settle(ok: boolean): void {
  failures = ok ? 0 : failures + 1;
  clearTimeout(pause);
  pause = undefined;
  if (!ok) {
    clearTimeout(timer);
    timer = undefined;
    pause = setTimeout(
      () => {
        pause = undefined;
        send();
      },
      Math.min(FIRST_PAUSE * 2 ** (failures - 1), LONGEST_PAUSE),
    );
  }
  schedule();
}

/** The page is going away or into the background. */
function leave(): void {
  if (!pause) send();
}

function hidden(): void {
  if (document.visibilityState === 'hidden') leave();
}

export const findings = {
  start(options: StartOptions): void {
    try {
      // A server that renders the page would mix up everyone it serves.
      if (typeof window === 'undefined') return;
      const id = options.person;
      const next = typeof id === 'string' || Number.isFinite(id) ? String(id).slice(0, 200) : '';
      if (!next) return;
      const nextApp = String(options.app);
      const nextCollector = String(options.collector ?? COLLECTOR);
      if (person !== next) send(); // what waits belongs to the person before
      person = next;
      app = nextApp;
      collector = nextCollector;
      // The same listener is only ever added once.
      document.addEventListener('visibilitychange', hidden);
      addEventListener('pagehide', leave);
      schedule();
    } catch {}
  },

  track(name: string, number?: number, tags?: Tags): void {
    try {
      if (typeof window === 'undefined' || queue.length >= MAX_EVENTS) return;
      if (typeof name !== 'string' || !NAME.test(name)) return drop('bad name');
      if (number != null && !Number.isFinite(number)) return drop('bad number');
      // Read once, so that what is checked is what is sent.
      const entries = tags == null ? undefined : Object.entries(tags).filter(([, value]) => value !== undefined);
      if (
        entries &&
        (typeof tags !== 'object' ||
          Array.isArray(tags) ||
          entries.length > 10 ||
          !entries.every(
            ([key, value]) =>
              key &&
              key.length <= 40 &&
              (typeof value === 'string'
                ? value.length <= 100
                : typeof value === 'boolean' || Number.isFinite(value)),
          ))
      )
        return drop('bad tags');
      const event = JSON.stringify({
        name,
        number: number ?? undefined,
        tags: entries && Object.fromEntries(entries),
        at: Date.now(),
      });
      if (event.length > MAX_CHARS) return drop(`over ${MAX_CHARS} characters`);
      queue.push(event);
      schedule();
    } catch {
      drop('it could not be read');
    }
  },
};
