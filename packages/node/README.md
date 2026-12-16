# @octadash/node

Send errors and events from a Node.js server to [Octadash](https://octadash.com).
No dependencies, Node 18 or newer.

```sh
npm install @octadash/node
```

```ts
import { Octadash } from '@octadash/node'

export const octadash = new Octadash({
  key: process.env.OCTADASH_KEY, // the source's key, from Set up in the panel
  host: 'https://ingest.example.com', // your Octadash ingest
  release: process.env.RELEASE,
})

// Product usage. Each event says `client: 'api'`; when one API serves several
// apps, say which app the person used, so Product usage splits by it.
octadash.track('signed_up', { distinctId: user.id, properties: { plan: 'pro' } })
octadash.track('note_saved', { distinctId: user.id, properties: { client: session.client } }) // 'web', 'ios'...

// Errors
try {
  await charge(order)
} catch (err) {
  octadash.captureException(err, {
    distinctId: user.id,
    tags: { gateway: 'stripe', customer: account.id }, // customer: Errors shows who pays
    breadcrumbs: [{ category: 'checkout', message: 'card tokenized' }], // what came before
  })
}

// Costs: what one use cost, and for which customer
octadash.cost({
  provider: 'Google Maps',
  item: 'Dynamic Maps',
  amount: 0.007, // or unitPrice with quantity
  currency: 'USD',
  customer: account.stripeCustomerId, // the gateway's id, to see revenue next to cost
})

// Queues: BullMQ job counts and the oldest wait, every 30 seconds, as metrics
octadash.watchQueues([emailQueue, billingQueue])
```

- `client` in the options changes the default (`'api'`); a `client` in an
  event's properties wins.
- Uncaught exceptions and unhandled rejections are reported, then the process
  exits with 1, as Node does. `captureUncaught: false` turns that off.
- Calls never throw and never wait. What is sent is batched and tried again a
  few times when the ingest does not answer (a redeploy).
- Without a key every call does nothing, so local runs send nothing.
- In a short script, `await octadash.shutdown()` before it ends.

Each version is published by GitHub Actions from
[octadash/octadash](https://github.com/octadash/octadash) through npm trusted
publishing, with provenance: `npm audit signatures` checks it.

Docs: [docs.octadash.com/send-data/node](https://docs.octadash.com/send-data/node).
MIT license.
