# @shiplean/findings

Counts which features of a web app are used, and sends the counts to [ShipLean](https://github.com/ShipLean/ShipLean) in the background.

Not released yet: `findings.start` and `findings.track` do nothing.

```ts
import { findings } from '@shiplean/findings';

findings.start({ app: 'ExampleApp', person: user.id });
findings.track('deck.exported', 12, { format: 'pdf' });
```
