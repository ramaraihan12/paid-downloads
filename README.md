# paid-downloads

[![ci](https://github.com/ramaraihan12/paid-downloads/actions/workflows/ci.yml/badge.svg)](https://github.com/ramaraihan12/paid-downloads/actions/workflows/ci.yml)

A small storefront for digital downloads. A buyer picks a currency, pays, and gets the file through a link that stops working after 60 seconds. The shop in the demo, Feint & Margin, sells ruled paper as PDFs. The shop is made up, and the papers are drawn by the code in this repo.

Live demo: https://feint-and-margin.vercel.app. Buy a paper, press the approve button, download it, then ask for some or all of the money back. Nothing is charged. The free database sleeps when idle, so the first purchase after a quiet spell takes a few seconds longer.

No real money moves. Payments run against a built-in test provider that has no card form, only a button to approve and a button to decline. Refunds are answered the same way. Its webhooks are real HTTP requests with real signatures.

![The shop, with sheets of ruled paper on a green cutting mat](docs/shop.png)

## How it works

- **Orders.** A purchase copies the price from the catalogue into a new order and sends the buyer to the payment page. Only a webhook can mark an order as paid. Coming back from the payment page changes nothing.
- **Webhooks.** Each one carries an HMAC-SHA256 signature over a timestamp and the raw body. A bad signature, or one older than five minutes, is refused before the database is touched. The event id and the order change commit in one transaction with the order row locked, so the same event sent twice, or twice at the same moment, counts once. If the transaction fails, nothing is recorded and the provider can send it again.
- **Order of events.** Received money wins. A failure that arrives after a payment is ignored, and a payment that arrives after a failure still marks the order as paid. An event with the wrong amount or currency is recorded and changes nothing.
- **Refunds.** A visitor can refund their own order, all at once or in parts. The shop first sets the amount aside in a transaction with the order row locked, and only then asks the provider. A webhook brings the answer. Requests that arrive together cannot add up to more than the price, and a check constraint in Postgres refuses it as well. Each form carries its own id, so sending it twice asks for one refund, and a request that broke off halfway can be repeated.
- **Access.** The download closes as soon as the whole price is refunded or on its way back, and opens again if the refund is refused. A partial refund leaves it open. A link that was already signed keeps working until its 60 seconds are over.
- **Personal copies.** Buyers never get the original file. Once a payment arrives, a background job stamps the order number on every page and saves the result as that buyer's own copy. The webhook does not wait for the job, and a job that fails cannot undo a payment: if the copy is missing when the buyer downloads it, it is made then. Making it twice gives the same bytes.
- **Files.** The PDFs sit in a private S3-compatible bucket (Backblaze B2 for the demo). Each key does one job. One only reads the originals in `products/`. One keeps the copies in `copies/` and signs the link for a download. A third uploads the originals, and the app never uses it.
- **Money.** Amounts are integers in the smallest unit of the currency, so $4.00 is stored as 400 and ¥600 as 600. Prices are set per currency, not converted. Prices and times are shown the way the buyer's browser formats them, in the buyer's time zone.
- **Visitors.** There are no accounts and no email field. A random cookie ties orders to a browser, and the database only stores its hash. Someone else's order answers 404, like an order that does not exist.
- **Limits.** Purchases, payments, refunds and downloads are limited per visitor each hour, and all but payments also for the whole shop each day. The counters live in Postgres under a keyed hash of the IP address, never the address. Orders are deleted after 30 days, during later purchases, so nothing runs on a schedule.

![A paid order with its download button](docs/order.png)

## Break it yourself

The test payment page can also misbehave. On any order you can:

- lose the message on its way to the shop, then send it later;
- send the same message again, or three times at once;
- send a late "declined" after an approval;
- send the wrong amount, or a forged signature.

The page lists the last ten messages and what the shop answered. Repeated, forged and wrong messages change nothing. If the approval was lost, a late "declined" is the first thing the shop hears and it believes it, until the approval is sent again and wins.

![The test provider, with the messages it sent and what the shop answered](docs/provider.png)

## The AWS version

The live demo does not use AWS, and this part has not been deployed yet. `infra/aws` has Terraform code for a version where the files sit in S3 and the background job goes through an SQS queue to a Lambda function. The function runs the same code that makes the copies in the app.

CI installs all of it on [moto](https://github.com/getmoto/moto), an emulator of AWS, sends a job through the queue, downloads the copy, removes everything and installs it again. An emulator cannot prove everything. [docs/aws.md](docs/aws.md) lists what it leaves open, along with the permissions of each role and the steps to install and close the environment.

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
pnpm test:e2e                   # needs pnpm build; the first time also pnpm exec playwright install
```

- The webhook tests run against Postgres and send duplicate, simultaneous, late, out-of-order, replayed and tampered events.
- The refund tests ask for too much, for the same refund twice, for several at the same moment and for someone else's order. They also break the connection between the shop and the provider, and pick the refund up again.
- The storage tests try what each key must not be able to do: write, delete or read outside its prefix, and use a link that is expired, altered or meant for another file. The S3 server is [versitygw](https://github.com/versity/versitygw), with the policy in `infra/s3/bucket-policy.json`.
- The Terraform tests check what each role may do and who may use it. `infra/aws/emulator.sh` is the emulator run from CI.
- The browser tests buy, decline, download and refund in Chromium, Firefox and WebKit, on desktop and phone screens, also with only the keyboard and with JavaScript off. They run axe on every page and check the colour contrast of text against WCAG AA.

## What it does not do

- Take real payments. A real provider has to implement the three functions in `src/lib/payments/provider.ts`, and there is no such implementation yet.
- Decide who deserves a refund. Visitors refund their own orders here, even after downloading the file. A real shop would put a person or a rule in between.
- Take a file back. A full refund stops new links, but a PDF that was already downloaded stays with the buyer.
- Stop sharing. A signed link works for anyone, any number of times, until its 60 seconds are over. The order number on the pages shows where a copy came from, and it can be removed.
- Prove that everyone can use it. The automated accessibility checks only find what a tool can measure, and nobody has tested the shop with a screen reader yet.
- Send email. Clearing the browser's cookies loses the order.

## Stack

TypeScript, Next.js 16 and React 19, Postgres 17 with Drizzle ORM, S3-compatible storage, Terraform, Vitest, Playwright, axe-core, Docker Compose and GitHub Actions.

## License

MIT, including the papers.
