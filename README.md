# paid-downloads

[![ci](https://github.com/ramaraihan12/paid-downloads/actions/workflows/ci.yml/badge.svg)](https://github.com/ramaraihan12/paid-downloads/actions/workflows/ci.yml)

A small storefront for digital downloads. A buyer picks a currency, pays, and gets the file through a link that stops working after 60 seconds. The shop in the demo, Feint & Margin, sells ruled paper as PDFs. The shop is made up, and the papers are drawn by the code in this repo.

Live demo: https://feint-and-margin.vercel.app. Buy a paper, press the approve button and download it. Nothing is charged. The free database sleeps when idle, so the first purchase after a quiet spell takes a few seconds longer.

No real money moves. Payments run against a built-in test provider that has no card form, only a button to approve and a button to decline. Its webhooks are real HTTP requests with real signatures.

![The shop, with sheets of ruled paper on a green cutting mat](docs/shop.png)

## How it works

- **Orders.** A purchase copies the price from the catalogue into a new order and sends the buyer to the payment page. Only a webhook can mark an order as paid. Coming back from the payment page changes nothing.
- **Webhooks.** Each one carries an HMAC-SHA256 signature over a timestamp and the raw body. A bad signature, or one older than five minutes, is refused before the database is touched. The event id and the order change commit in one transaction with the order row locked, so the same event sent twice, or twice at the same moment, counts once. If the transaction fails, nothing is recorded and the provider can send it again.
- **Order of events.** Received money wins. A failure that arrives after a payment is ignored, and a payment that arrives after a failure still marks the order as paid. An event with the wrong amount or currency is recorded and changes nothing.
- **Files.** The PDFs sit in a private S3-compatible bucket (Backblaze B2 for the demo). The app holds a key that can read `products/` and nothing else, and uses it to sign a link for one file. A second key can upload to `products/`, and the app never uses it.
- **Money.** Amounts are integers in the smallest unit of the currency, so $4.00 is stored as 400 and ¥600 as 600. Prices are set per currency, not converted. Prices and times are shown the way the buyer's browser formats them, in the buyer's time zone.
- **Visitors.** There are no accounts and no email field. A random cookie ties orders to a browser, and the database only stores its hash. Someone else's order answers 404, like an order that does not exist.
- **Limits.** Purchases, payments and downloads are limited per visitor each hour, and purchases and downloads also for the whole shop each day. The counters live in Postgres under a keyed hash of the IP address, never the address. Orders are deleted after 30 days, during later purchases, so nothing runs on a schedule.

![A paid order with its download button](docs/order.png)

## Run it

You need Node 24, pnpm and Docker.

```bash
cp .env.example .env
docker compose up -d --wait     # Postgres, and an S3 server that checks signatures and policies
pnpm install
pnpm setup:local                # tables, bucket and policy, then the six PDFs
pnpm build && pnpm start        # http://localhost:3020
```

`pnpm dev` works too. `.env.example` explains every variable.

## Tests

```bash
pnpm test                       # needs the two containers and pnpm setup:local
pnpm test:e2e                   # needs pnpm build; the first time also pnpm exec playwright install chromium
```

- The webhook tests run against Postgres and send duplicate, simultaneous, late, out-of-order, replayed and tampered events.
- The storage tests try what each key must not be able to do: write, delete or read outside its prefix, and use a link that is expired, altered or meant for another file. The S3 server is [versitygw](https://github.com/versity/versitygw), with the policy in `infra/s3/bucket-policy.json`.
- The browser tests buy, decline and download on a desktop and a phone screen, once with only the keyboard and once with JavaScript off.

## What it does not do

- Take real payments. A real provider has to implement the two functions in `src/lib/payments/provider.ts`, and there is no such implementation yet.
- Refund. An order ends as paid or declined.
- Stop sharing. A signed link works for anyone, any number of times, until its 60 seconds are over. The PDF itself has no protection.
- Send email. Clearing the browser's cookies loses the order.

## Stack

TypeScript, Next.js 16 and React 19, Postgres 17 with Drizzle ORM, S3-compatible storage, Vitest, Playwright, Docker Compose and GitHub Actions.

## License

MIT, including the papers.
