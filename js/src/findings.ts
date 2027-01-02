import { LIBRARY } from './version.js';
import type { Tags } from './wire.js';

export interface StartOptions {
  app: string;
  person?: string | number;
  collector?: string;
}

type Signal = 'session.active' | 'user.active';
/** One that is owed. A new one is a new object, so that an old answer can't mark it as delivered. */
interface Owed {
  at: number; // a repeat keeps the time it first had
}

// A const enum, so that tsc writes the values where they are used: a page downloads fewer bytes.
const enum Limit {
  Wait = 10_000, // ms: from the first thing waiting to the send, and how long a send may take
  FirstPause = 60_000, // after a failure, doubled each time
  LongestPause = 3_600_000,
  IdleSeconds = 1800, // a session ends after this long without use
  Events = 50,
  Chars = 400, // 50 events and the 2 signals, 3 bytes a character at most, stay under the 64 KiB of keepalive
}
const NAME = /^[a-z\d][\w.:/-]{0,99}$/i;
// U+0000, or half a surrogate pair such as an emoji cut in two: the collector would refuse the whole batch.
const UNSTORABLE = /[\0\p{Cs}]/u;
const COOKIE = /(?:^|; )findings_session=([\da-f]{32})/;
const PASSIVE = { capture: true, passive: true };

// What waits. Each event is kept as finished JSON: one that can't be written can't block the ones behind it.
const queue: string[] = [];
// What is owed.
// A new map at each start and stop, so that the answer to an older request changes nothing.
let owed = new Map<Signal, Owed>();
// The session.
let session: string | undefined;
let writtenAt = 0;
let heldUntil = 0; // set while the cookie can't be read back, so that the id is only in memory

let app: string | undefined; // undefined when not running
let collector: string;
let person: string | undefined; // undefined before identify, '' when the id can't be sent
let personTags: Tags | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let pause: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let warned = false;

/** Text the collector takes, of `max` characters at most. */
function storable(text: unknown, max: number): boolean {
  return typeof text === 'string' && text.length <= max && !UNSTORABLE.test(text);
}

function warn(what: string): void {
  try {
    if (warned) return;
    warned = true; // first: a wrapped console may call track
    console.warn(`findings: ${what}`);
  } catch {}
}

/** The event, read once. Throws why it is refused. */
function checked(name: string, number?: number, tags?: Tags) {
  // Checked first, because Object.entries would expand a long string.
  if (tags != null && (typeof tags !== 'object' || Array.isArray(tags))) throw 'bad tags';
  // Read once, so that what is checked is what is sent.
  const entries = tags == null ? undefined : Object.entries(tags).filter(([, value]) => value !== undefined);
  if (
    entries &&
    (entries.length > 10 ||
      !entries.every(
        ([key, value]) =>
          key && storable(key, 40) && (storable(value, 100) || typeof value === 'boolean' || Number.isFinite(value)),
      ))
  )
    throw 'bad tags';
  const event = {
    name,
    number: number ?? undefined,
    tags: entries && (Object.fromEntries(entries) as Tags),
    at: Date.now(),
  };
  if (JSON.stringify(event).length > Limit.Chars) throw `over ${Limit.Chars} characters`;
  return event;
}

function owe(name: Signal): void {
  owed.set(name, { at: Date.now() });
}

function schedule(): void {
  if ((queue.length || owed.size) && !timer && !pause) timer = setTimeout(send, Limit.Wait);
}

async function send(): Promise<void> {
  const of = owed;
  const carried = [...owed];
  try {
    clearTimeout(timer);
    timer = undefined;
    const events = carried
      .map(([name, { at }]) => JSON.stringify({ name, tags: name[0] === 'u' ? personTags : undefined, at }))
      .concat(queue.splice(0));
    if (!events.length) return;
    const head = JSON.stringify({ app, library: LIBRARY, person: person || undefined, session, sent: Date.now() });
    const response = await fetch(collector, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' }, // no preflight
      body: `${head.slice(0, -1)},"events":[${events}]}`,
      keepalive: true, // finishes after the page is gone
      referrerPolicy: 'no-referrer', // the page's address may hold secrets; Origin is still sent
      credentials: 'omit', // no cookies
      signal: AbortSignal.timeout?.(Limit.Wait),
    });
    settle(of, response?.status === 204 ? carried : undefined);
  } catch {
    settle(of); // no answer in time, or an app that replaced fetch with something that throws
  }
}

/** A failed batch's events are gone. What waits, and what comes after, is held until the pause ends. */
function settle(of: typeof owed, delivered?: [Signal, Owed][]): void {
  if (of !== owed || (!delivered && pause)) return; // requests that fail in one outage count as one failure
  delivered?.forEach(([name, signal]) => owed.get(name) === signal && owed.delete(name));
  failures = delivered ? 0 : failures + 1;
  clearTimeout(pause);
  pause = undefined;
  if (!delivered) {
    clearTimeout(timer);
    timer = undefined;
    pause = setTimeout(
      () => {
        pause = undefined;
        send();
      },
      Math.min(Limit.FirstPause * 2 ** (failures - 1), Limit.LongestPause),
    );
  }
  schedule();
}

/** Before the person or the session changes: what waits belongs to the one before. */
function flush(): void {
  if (!queue.length) return;
  if (pause) queue.length = 0;
  else send();
}

/** Writes the session cookie, if told to, and reads it. An empty value removes it. */
function cookie(value?: string): string | undefined {
  try {
    if (value !== undefined) {
      document.cookie = `findings_session=${value}; Path=/; Max-Age=${value ? Limit.IdleSeconds : 0}; SameSite=Lax${
        location.protocol === 'https:' ? '; Secure' : ''
      }`;
    }
    return COOKIE.exec(document.cookie)?.[1];
  } catch {
    return undefined; // a sandboxed frame throws
  }
}

/** The session is in use: goes on with it, or begins one. */
function renew(): void {
  const now = Date.now();
  // The cookie wins, so that tabs agree.
  const next =
    cookie() ||
    (now < heldUntil && session) ||
    crypto.getRandomValues(new Uint8Array(32)).reduce((id, byte) => id + (byte & 15).toString(16), '');
  if (next !== session) {
    flush();
    session = next;
    writtenAt = 0;
    owed.clear();
    owe('session.active');
    if (person) owe('user.active');
    schedule();
  }
  if (now - writtenAt >= 60_000) {
    heldUntil = cookie(next) ? 0 : now + Limit.IdleSeconds * 1000;
    writtenAt = heldUntil ? 0 : now; // refused: written at each use, which moves the end
  }
}

// Nothing of a press or a key is read. A page that is left or becomes hidden sends; anything else is use.
function heard({ type }: Event): void {
  try {
    if (type === 'pagehide' || (type === 'visibilitychange' && document.visibilityState === 'hidden')) {
      if (!pause) send();
    } else if (app) renew(); // a page that broke removeEventListener still calls this after stop
  } catch {} // an app that broke what renewing needs
}

// The same listener is only ever added once.
function listen(how: 'addEventListener' | 'removeEventListener'): void {
  for (const type of ['visibilitychange', 'pagehide', 'pointerdown', 'keydown']) window[how](type, heard, PASSIVE);
}

/** Forgets everything but the session. */
function halt(): void {
  clearTimeout(timer);
  clearTimeout(pause);
  timer = pause = person = app = undefined;
  owed = new Map();
  failures = queue.length = 0;
  listen('removeEventListener');
}

export const findings = {
  start(options: StartOptions): void {
    try {
      // A server that renders the page would mix up everyone it serves.
      if (typeof window === 'undefined') return;
      const name = options?.app;
      const nextApp = typeof name === 'string' ? name.trim() : '';
      if (!nextApp || !storable(nextApp, 60)) return warn('not started: bad app');
      const nextCollector = String(options.collector ?? 'https://shiplean.app/v1/findings');
      if (app && (app !== nextApp || collector !== nextCollector)) halt();
      owed = new Map(owed);
      app = nextApp;
      collector = nextCollector;
      listen('addEventListener');
      renew();
      owe('session.active');
      if (options.person !== undefined) findings.identify(options.person);
      schedule();
    } catch {}
  },

  identify(id: string | number, tags?: Tags): void {
    try {
      if (!app) return;
      if (!(typeof id === 'string' ? id : Number.isFinite(id))) return warn('person ignored: none');
      let next = String(id);
      // An id that can't be sent is left out, not cut: cut ids could count two people as one.
      if (!storable(next, 200)) {
        next = '';
        warn('person id left out: too long or unreadable text');
      }
      let nextTags: Tags | undefined;
      try {
        nextTags = checked('user.active', undefined, tags).tags;
      } catch {
        warn('person tags left out');
      }
      if (next !== person) {
        // The first person takes what waits; a later one leaves it to the one before.
        if (person !== undefined) {
          flush();
          owed.clear();
          owe('session.active');
        }
        person = next;
        if (next) owe('user.active');
      }
      personTags = nextTags;
      schedule();
    } catch {}
  },

  track(name: string, number?: number, tags?: Tags): void {
    try {
      if (!app) return;
      renew();
      if (queue.length >= Limit.Events) return;
      if (typeof name !== 'string' || !NAME.test(name)) return warn('event dropped: bad name');
      if (number != null && !Number.isFinite(number)) return warn('event dropped: bad number');
      queue.push(JSON.stringify(checked(name, number, tags)));
      schedule();
    } catch (why) {
      warn(`event dropped: ${typeof why === 'string' ? why : 'it could not be read'}`);
    }
  },

  stop(): void {
    try {
      session = undefined;
      cookie(''); // before halt, which throws if the page broke removeEventListener
      halt();
    } catch {}
  },
};
