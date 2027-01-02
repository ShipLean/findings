# @shiplean/findings

Counts which features of a web app are used, how many sessions it gets and how many people are active a day. It sends the counts to [ShipLean](https://github.com/ShipLean/ShipLean) in the background.

## Install

```sh
npm install @shiplean/findings
```

## Use

Start when your JavaScript loads. Ask your own server first, and start only if counting is on. The address `/counting` is an example: your server answers with the app's name, or with `null` when counting is off. Your app must not wait for the answer, or break without it.

```ts
import { findings } from '@shiplean/findings';

async function startCounting() {
  try {
    const answer = await fetch('/counting');
    if (!answer.ok) return;
    const counting: { app: string; collector?: string } | null = await answer.json();
    if (counting) findings.start(counting);
  } catch {
    // No answer: nothing is counted, and the app goes on.
  }
}

let started = startCounting(); // not awaited

// Call this after sign-in, and again on each load while someone is signed in.
export function signedIn(userId: string) {
  started = started.then(() => findings.identify(userId));
}
```

`identify` says who is signed in. It does nothing before `start`, so it waits here for `startCounting` to finish. Uses tracked before `start` are lost.

Then count what is used:

```ts
findings.track('deck.exported');
```

`stop` ends the counting: what waits is dropped and the cookie is removed. Nothing is counted until the next `start`.

```ts
findings.stop();
```

`app` is your app's name, as set in the ShipLean project that collects it: 1 to 60 characters, not counting spaces at either end, with no U+0000 and no half of a surrogate pair. `person` is your own id for the person; the collector keeps only a hash of it. `collector` is the address to send to, and is `https://shiplean.app/v1/findings` unless you give another. `start` also takes `person`, which does the same as `identify` without tags.

`start` and `identify` send by themselves. Without `identify`, sessions and uses are counted, but nobody counts as an active user.

Tags on `identify` say how the server is set up, so that you can compare setups. Give them in the same place, after `start`:

```ts
findings.identify(userId, { backups: 's3' });
```

A use can carry a number and up to 10 tags, such as the variant of an A/B test:

```ts
findings.track('deck.exported', 12, { format: 'pdf', variant: 'B' });
findings.track('theme.changed', undefined, { variant: 'A' });
```

| | Rule |
|---|---|
| Name | 1 to 100 of `A-Z a-z 0-9 . _ : / -`, starting with a letter or digit |
| Number | A finite number |
| Tags | Keys of 1 to 40 characters. Values: a string of at most 100 characters, a finite number or a boolean |
| Whole event | At most 400 characters as JSON |
| Any name or text | No U+0000, and no half of a surrogate pair, such as an emoji cut in two by `slice()` |

An event that breaks a rule is dropped. Tags on `identify` follow the same rules; bad tags are left out, and the person is still counted. An empty or missing person is ignored. A person over 200 characters, or with such text, is left out: the uses are still counted, without a person, and that person is not an active user. Without a usable `app`, `start` does not start. The console gets one warning for the page, for the first of these.

## Signing out and the admin's switch

After someone signs out, load the page again. Otherwise uses still go out under the person before, until `identify` names another.

Without a page load, and when your admin changes the setting, call `stop`, then ask your server again and start:

```ts
export function countAgain() {
  started = started.then(() => {
    findings.stop();
    return startCounting();
  });
}
```

Call `countAgain`, then `signedIn` if somebody is signed in. Both wait their turn behind `started`. Without that, the next person's `identify` can run before `start` and be lost, and an answer that was on its way can turn counting back on after the admin turned it off.

## Content security policy

If your app sends one, allow the collector:

```
connect-src 'self' https://shiplean.app
```

## Sessions and active users

A session is one visit to your app. It ends after 30 minutes without use. These renew it: `start`, `track`, a press, a key, or the tab becoming visible. Nothing about the press or the key is read or sent.

The library keeps the session in a cookie:

| | |
|---|---|
| Name | `findings_session` |
| Holds | A random id of 32 hex digits, and nothing else |
| Lasts | Until 30 minutes after the last use. It is written at most once a minute, so a session ends 29 to 30 minutes after the last use |
| Where | Only your own site: no `Domain`, `Path=/`, `SameSite=Lax`, and `Secure` on https |

In some countries a cookie for statistics needs the visitor's consent. Your app has to see to that: call `start` only when it may.

## What is sent

- The app's name, the library's version, the session's id and, after `identify`, the person's id.
- For each use: its name, its number and tags if you gave them, and the time.
- Two signals the library adds by itself: `session.active` on each load and for each new session, and `user.active`, with the tags you gave `identify`, when someone is signed in.
- What the browser adds to any request (never the page's address as `Referer`): your app's address as `Origin`, which tells installations apart, the `User-Agent`, the language, and the IP address it comes from.

A request doesn't say which page was open. Nothing about a click, a key or an error is read or sent. The session's id is kept in the cookie `findings_session`: a random id, in a cookie only for your own site, that lasts until 30 minutes after the last use. The id goes in the request to the collector; the cookie itself does not. Don't put names, email addresses or text people wrote into names or tags.

## Turning it off

Don't call `findings.start`. Without it nothing is sent and the cookie `findings_session`, with its random id, is not set. The cookie is only for your own site and lasts 30 minutes after the last use. Give your app's admin a setting that turns counting off, and tell them that it is on. `findings.stop()` stops a page that is open and removes the cookie. Another open tab keeps sending until it is loaded again.

The library sends from every host, `localhost` and automated tests included. Keep your tests off other hosts with a proxy that isn't there, in `playwright.config.ts`:

```ts
use: { launchOptions: { proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost,127.0.0.1' } } },
```

`page.route` and `context.route` aren't enough: they miss the request that goes out as a page is left. Firefox drops a proxy set directly in `use` as a context closes.

## How it sends

- Events wait in memory, at most 50; the next one is dropped. The two signals come on top. What waits before the first `identify` is sent under that person.
- One request goes 10 seconds after the first waiting event or signal, and one when the page is hidden or left. A page that closes may send the two signals twice, which changes no count of sessions or people.
- Call `start` once for each page load, not on every render: each call sends `session.active` again.
- When the person or the session changes, what waits is sent at once under the earlier one. During a pause it is dropped instead.
- Anything but a `204` within 10 seconds drops that request's events. They are not sent again. The library then pauses for 1 minute, doubling each time up to 1 hour, until a request succeeds. Requests that fail during a pause don't lengthen it. The two signals are the exception: they go with each request until one is answered `204`.
- It never throws, and nothing waits for the collector.
- On a server that renders the page there is no `window`, and it does nothing.

## Known limits

- The counts are not totals. Ad blockers, company networks and security policies can stop the requests.
- What waits is lost if the browser crashes. On iPhone and iPad, closing a tab may not tell the page at all.
- A browser shares 64 KB between all of a page's requests that may outlive it, so a second large batch sent while one is under way can be lost.
- Firefox before 133 ignores `keepalive`, so it may lose what is sent as the page is left.
- Only the session's id is stored on the device, so a page that is offline loses what it can't send.
- Cookies ignore the port, so two apps on one host share a session id.
- Two tabs opened in the same moment can count one session too many.
- Where the cookie can't be set, each page keeps its own session.
