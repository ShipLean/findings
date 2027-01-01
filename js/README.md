# @shiplean/findings

Counts which features of a web app are used, and sends the counts to [ShipLean](https://github.com/ShipLean/ShipLean) in the background.

## Install

```sh
npm install @shiplean/findings
```

## Use

```ts
import { findings } from '@shiplean/findings';

// Once, when you know who is signed in.
findings.start({ app: 'ExampleApp', person: user.id });

// Wherever something is used.
findings.track('deck.exported');
```

`app` is your app's name, as set in the ShipLean project that collects it: 1 to 60 characters, not counting spaces at either end, with no U+0000 and no half of a surrogate pair. `person` is your own id for the person; the collector keeps only a hash of it. `collector` is the address to send to, and is `https://shiplean.app/v1/findings` unless you give another.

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

An event that breaks a rule is dropped. A `person` over 200 characters, or with such text, is left out: the uses are still counted, without a person. Without a usable `app`, or without a `person`, `start` does not start. The console gets one warning for the page, for the first of these.

After someone signs out without a reload, uses still go out under the person before, until `start` names another. Reload the page on sign-out.

## Content security policy

If your app sends one, allow the collector:

```
connect-src 'self' https://shiplean.app
```

## What is sent

- The app's name, the library's version and the person's id.
- For each use: its name, its number and tags if you gave them, and the time.
- What the browser adds to any request (never the page's address as `Referer`): your app's address as `Origin`, which tells installations apart, the `User-Agent`, the language, and the IP address it comes from.

No cookies, and nothing is collected by itself: no page views, clicks or errors. Don't put names, email addresses or text people wrote into names or tags.

## Turning it off

Don't call `findings.start`. Nothing is sent without it. Give your app's admin a setting that does this, and tell them that it is on. A page that is already open keeps sending until it is reloaded.

The library sends from every host, `localhost` and automated tests included. Keep your tests off other hosts with a proxy that isn't there, in `playwright.config.ts`:

```ts
use: { launchOptions: { proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost,127.0.0.1' } } },
```

`page.route` and `context.route` aren't enough: they miss the request that goes out as a page is left. Firefox drops a proxy set directly in `use` as a context closes.

## How it sends

- Events wait in memory, at most 50; the next one is dropped. What you track before `start` is sent under the person `start` names.
- One request goes 10 seconds after the first waiting event, and one when the page is hidden or left.
- When `start` names another person, what waits is sent at once under the earlier one. During a pause it is dropped instead.
- Anything but a `204` within 10 seconds drops that request's events. Nothing is sent again. The library then pauses for 1 minute, doubling each time up to 1 hour, until a request succeeds. Requests that fail during a pause don't lengthen it.
- It never throws, and nothing waits for the collector.
- On a server that renders the page there is no `window`, and it does nothing.

## Known limits

- The counts are not totals. Ad blockers, company networks and security policies can stop the requests.
- What waits is lost if the browser crashes. On iPhone and iPad, closing a tab may not tell the page at all.
- A browser shares 64 KB between all of a page's requests that may outlive it, so a second large batch sent while one is under way can be lost.
- Firefox before 133 ignores `keepalive`, so it may lose what is sent as the page is left.
- Nothing is stored on the device, so a page that is offline loses what it can't send.
