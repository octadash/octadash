# Decisions log

Decisions taken without the owner while he was away, so he can review them in
one place. Newest at the bottom of each night. Each line says what was decided
and why; anything here can be reversed.

## Night of 2026-11-28

- **Uptime board shows "Slow" as a display state, not an emergency.** The
  emergencies canvas lists slow responses as a signal that never sends a
  message. Until signals have their engine, a monitor reads "Slow" on the
  Uptime board when its median over the last hour is at least 2 s and at least
  twice its median over the period shown.
- **"Late" on the board** means a heartbeat is past its due time but still
  inside its grace. After the grace it is down, as before.
- **Same-IP note.** Each check remembers the address the host resolved to, and
  a monitor that goes down keeps it on its emergency. When two or more open
  emergencies of different products share an address and started within 10
  minutes of each other, the board says so. They are never merged.
- **Certificates tile** counts certificates that expire in 14 days or less,
  the same line where the board already paints them in amber.
- **Cloud sign-up** (decided by the project coordinator): open sign-up with the
  email confirmed before the first step. Self-hosted stays owner plus
  invitations.
- **Emergency page.** Anyone in the organization can take an emergency over
  from someone else ("Take over"): at night, whoever is awake fixes it. Each
  take, note and manual close is kept as an event (`incident_event`), so the
  page reads as a record and nothing is overwritten.
- **"Close anyway" asks why**, and the reason goes on the record. Closing an
  emergency whose monitor is still failing does not open a new one until the
  monitor recovers and fails again.
- **What Octadash checked** runs once, when a site or API goes down: where the
  name resolves, the certificate, the last answer, the control addresses
  (`OCTADASH_UPTIME_REFERENCE_URLS`) with their times, and whether the address
  is Octadash's own server. It is kept on the emergency, not repeated.
- **"Down at the same time"** lists the other open emergencies that started
  within an hour of this one, those on the same address first. Ticking them
  and pressing "I'm on these too" takes them all at once.
- **CI runs the migrations before the tests.** Tests in several packages read
  the auth tables, and the order of parallel runs decided whether they existed.
- **The emergency strip shows an emergency once its rule's wait is over**
  (2 minutes for a site down by default), the same moment the message goes
  out. A blip shorter than that never reaches the strip, and never turns it
  green.
- **"Octadash can't reach its outside watcher"** is a second strip line, shown
  only to owners and admins: it is about the install, not a product, and a
  member cannot fix it.
- **The strip names up to 3 emergencies**; from 4 on it counts them, says when
  they started together and which server most of them share. "See all" lists
  every one; nothing is grouped.
- **Ended by hand turns the strip green too**, saying "closed by Ana" instead of
  "is back", so nobody reads a closed emergency as a recovery.
- **Link-style buttons use the brand accent** (`--brand`) instead of the
  primary magenta: the primary failed contrast on the dark theme.
- **The 11 kinds of emergency**: the rules list shows the 8 not built yet,
  dimmed and already set, each in its area (domain expiring sits under Uptime
  as coming later). "Octadash itself" stays the outside watcher for now; the
  queue and disk checks come with the install health page, since the worker
  cannot see the database disks from its container.
- **A visit is a visitor on one calendar day** (in the organization's time
  zone). Entry page, channel, source and campaign come from the visit's first
  page view, so a click inside the site never counts as "Direct".
- **Channels** are worked out from the referrer and UTM tags, in this order:
  paid, email, AI assistants, search, social, direct, other sites.
- **Returning visitors** are counted only for sources that turned on "Count
  returning visitors"; the tile says how many sources count them. A visitor
  returns when the same id was seen on an earlier day in the last 90 days.
- **Today compares with yesterday up to the same hour**, so the numbers are
  fair in the morning. Periods are Today, 24 hours, 7 and 30 days; a custom
  range comes later.
- **Places show countries only** for now. Regions and cities need a larger
  location database in the ingest; the list is built so they fit as tabs.
- **The chart has no split by product yet**; the Products card lists each
  product's numbers and filters by it.
- **Filters** are one value per list (up to 6 at once), kept in the address so
  a link shows the same view. Details opens a side sheet with search, "load
  more" and CSV export (up to 10,000 rows).
- **Set up Traffic** reuses a product's existing source ("Use for Traffic")
  before asking for a new one, so the same key sends errors, events and page
  views. Step 3 asks every 3 seconds whether a page view arrived.
- **Product settings** follow the ProductSettings canvas: General (name,
  address, every area with its state, rules, danger zone), Sources (list, one
  page per source) and Alert rules (the rules list moved there from the
  General page).
- **Old product keys became a source named "Main"**, with platform "Other",
  so every key belongs to a source and shows on the Sources page. Products
  that never used that key show "Main · Never received"; delete it there.
  New products start with no key.
- **Renaming keeps old links working** through an alias table. If another
  product later takes the old address, that product wins.
- **Deleting a product asks for its name**, typed, as the canvas says.
- **Key rotation** offers Now, 1 hour, 24 hours (default) and 7 days. Old keys
  still working show with when they stop and a "Stop now" button.
- **Not built yet from the canvas**: the OpenTelemetry endpoint (the ingest
  does not take OTLP yet), counting data sent with an old or deleted key, who
  marked an area "not used" and when, and payment connections under "Also
  sending data". Each comes with its engine. "What it sends" shows Errors and
  Logs as "coming later".
- **A source "went quiet"** after 24 hours without data: the Sources page then
  says "Nothing for 3 days" with a diamond, instead of the green dot.
- **TV mode** follows the TV canvas: the strip of emergencies on top, one tile
  per product (status in word and icon, who is on it, 4 hours of checks, three
  numbers, a sparkline), "What happened" in the footer. Products in trouble
  come first and stay on every page; the screen turns the page every 20
  seconds. It opens from "TV mode" on the Overview, a group and a product.
- **The numbers offered on a tile are only the ones already built**: online
  now, page views today, events today and response time. Errors, sales and
  sign-ups join the list when their areas exist.
- **One private link per organization**. Making a new one stops the old one;
  "Stop link" turns it off. The token is shown once and only its hash is
  stored. The link opens the screen with the settings chosen when it was made,
  and shows nothing else. "Last opened" has no place or device, only the time.
- **Sound is off by default.** Browsers only play sound after a click, so the
  TV shows "Allow sound" once.
- **A product whose monitor is down counts as down** on the TV, even before
  its emergency opens, so the header never says "all up" while a tile says
  "Down".
- **Errors engine first, screens next.** The ingest takes Sentry envelopes and
  `/store/` (tested with the real `@sentry/node` 9) and the Octadash script now
  reports uncaught errors and rejected promises (at most 10 per page, each
  message once) plus `octadash.captureException`. `data-release` and
  `data-environment` on the script tag mark the release.
- **Errors keep 90 days** by default (Sentry's paid plans keep 90). Per-area
  retention will change it.
- **The person hit is what the app sends as its user**, as Sentry does; with
  no user, the daily visitor hash. E-mails and names are stored only when the
  app sends them. Masking comes with the retention settings.
- **"Resolve in next release"** follows Sentry: events from the release the
  issue was last seen in, or with no release, do not reopen it.
- **A batch retried after a failure counts twice in the issue's total** in
  Postgres; screens read counts from ClickHouse, which drops the repeated
  insert, so only the "ignore until N more events" condition can fire early.
- **Errors screens follow the canvas**: four numbers on top (errors, issues
  hit, new issues, people hit), the chart with the period before, then the
  issues table with tabs (Unresolved, New, Regressed, Mine, Resolved, Ignored)
  and the order by people hit first. The issue page has its actions, numbers,
  30 days in bars, where it happened (only the app's frames by default), what
  the person did before, who it hits and the event itself.
- **pt-BR keeps the word "issue"** ("issues", "Abertas", "Voltaram"). It is
  the word Sentry, GitHub and developers in Brazil use. Confirmed by the maintainer
  on the morning of 2026-11-28.
- **Not built yet, on purpose**: release marks on the chart and a SPIKE badge
  (they need the alert rule first), a search box for filters, source maps and
  commit details on the stack. "Set up Errors" is not a page yet: the empty
  state points to the source settings, where the DSN is.
- **Error spike follows the Emergencies canvas** (5× normal, at least 20
  errors, in 15 minutes). "Normal" is the same hour on each of the last 7 days,
  not the shape × level of signals: an emergency must be simple to explain. A
  product with no history fires on the minimum alone. Errors of ignored issues
  never count, as the Ignore dialog promises. The multiple and the minimum are
  editable per product (at least 1, so a rule cannot fire on every error).
- **A new issue is not an emergency.** Sentry tells on every new issue by
  default; here a new issue is data (the New tab and the number on top) and only
  a spike sends a message, so a busy product does not flood the channels.
- **The warning badge text now uses the theme's warning color**: the amber on
  its pale background failed contrast in the light theme.
- **Set up Errors is built** (`/p/<product>/errors/setup`, as in the Configure
  canvas): sources with "Use for Errors", a new source, the DSN, the code for
  11 platforms (the Octadash script for plain sites, the Sentry SDK for the
  rest), "Send test error" from the browser and a live wait for the first one.
  The snippets say plainly which SDKs were tested (so far `@sentry/node` 9).
  "Set up" on a product's Errors and Traffic cards now opens their setup page.
- **Errors joins the Overview and the product page**: an Errors number (fewer
  reads as good, so a drop is green), an Errors tab on the chart, an Errors
  column in the products table (events and issues hit) and, on the product
  page, an Errors card with the 3 unresolved issues hit most and errors per day
  over 14 days. Deploy marks and "out of normal" signals wait for their engine.
- **Product usage engine first, screens next.** The ingest takes PostHog SDKs
  (checked live with posthog-js and posthog-node), the script gains
  `identify(id)` and `reset()`, and the worker runs "Key event stopped".
  Recent posthog-js gzips its batches without saying so in the address or a
  header, so the ingest also recognizes gzip by its first bytes.
- **Person ids are stored as hashes, for every event.** `distinct_id` was kept
  as sent; now it is a hash of the product and the id, as the Product usage
  canvas promises ("Person ids are kept as hashes"). Traffic counts the same
  people as before, since it only needs the id to be stable.
- **Personal data is dropped at the door, not masked later.** Properties named
  like e-mail, phone, CPF, CNPJ, password or address, values that look like an
  e-mail or a document number, and PostHog's person properties never reach the
  queue. URL properties are kept as sent. Errors keep a plain user id (it finds
  the support case) but hash an e-mail.
- **Octadash keeps no person profiles.** PostHog's `$set`, `/engage/` and
  person properties are accepted and dropped. Funnels and retention work on the
  hashed id alone.
- **PostHog's extras are switched off by our flags answer** (autocapture,
  session recording, surveys, heatmaps), and the events they would send are
  dropped if they come anyway. Product usage is the events the app chooses to
  send; recordings and heatmaps are not on the roadmap.
- **Sign-ups need no setting**: `signup.completed` (the standard name),
  `signed_up` (the name the setup suggests) and the names other tools use all
  count. The canvas and the roadmap differed (snake_case or dotted); both work.
- **Key event stopped waits by the event's own pace**: the silence must pass
  the time 5 events normally take at this hour, and at least 30 minutes. A
  checkout that comes 60 times an hour fires after 30 minutes; one that comes
  twice an hour after 2.5 hours; one rarer than 5 a day at that hour never
  fires. It closes only when the next event arrives, so a night that turns
  quiet does not say "back". The minimum is called `silence`, not `minutes`,
  because `minutes` already means "wait before telling" on every rule.
- **"Key event" is "evento importante" in pt-BR**, as the rules preview
  already said.
- **The browser script grew to about 5 KB before gzip** (2 KB gzipped) with
  `identify`; the budget in the test moved from 4.5 KB to 5 KB.

### Product usage screens (2026-11-28)

- **"Normal?" compares with the same stretch one to four weeks before**, not
  the period just before: a Monday is read against Mondays. A month steps back
  in whole weeks (35 days) so it never overlaps itself. Out of normal is more
  than 30% under or 50% over; with fewer than 5 expected and seen, the column
  says "too few to tell" instead of a percentage.
- **Key events stay on the list with 0 in the period**, and a key event with
  an open "Key event stopped" goes to the top. That is when they matter.
- **A funnel belongs to one product.** On Overview or a group the "New funnel"
  form asks which product. Steps are typed one per line (up to 8), with the
  names seen lately offered as a hint; a picker can come later.
- **Retention shows whole weeks only.** A cohort that started before the
  period showed a partial first week and looked like a drop.
- **Retention cells use the primary color** at 50% or more; the brand tint
  with white text failed AA contrast in the dark theme.
- **Set up Product usage reuses a Traffic source** ("Use for Product usage")
  instead of making a second key, since the browser script already sends both.
- **Tables that scroll sideways on a phone are focusable regions**
  (`scrollLabel` on `Table`), so keyboard users can scroll them; axe flagged
  them at 390 px.

### Logs engine (2026-11-28)

- **OTLP only, as the canvas says**, protobuf and JSON. Protobuf is decoded
  by hand (about 200 lines) instead of adding protobufjs and generated code:
  the ingest is bundled into one file, and the logs messages are few and
  stable.
- **Traces and metrics are answered, not kept.** A Collector that exports all
  three gets a partial success saying so, instead of a 404 it would retry
  forever. Traces get their own step later.
- **Masking replaces, it does not drop.** Logs are for investigating, so the
  line stays and only the value becomes `[email]`, `[card]`, `[document]`,
  `[key]` or `[secret]`. Bare digit runs are left alone (they are usually
  ids); cards need a valid Luhn check. Product usage keeps dropping personal
  properties whole, as before.
- **Retention is per product and per line.** The canvas offers 7, 14, 30 or
  90 days per product. Each line keeps the days its product had when it
  arrived, and the table is partitioned by retention and day, so ClickHouse
  drops whole parts at night. Shortening the retention deletes older lines at
  once; lengthening it applies to new lines only.
- **Retention lives on `project_area`** (new `retention_days` column), so
  other areas can use the same setting later instead of a table each.
- **A saved search belongs to the organization**, like the canvas shows on
  All products; `product:` inside the query narrows it.
- **Log alert opens one emergency per product**, matching how every other
  emergency works (10 products failing at once read as 10, grouped in one
  message). It only counts lines that arrive after Alert is turned on, and it
  looks back at most an hour, so the quiet spell is capped at 60 minutes.
- **Errors now keep the trace id** (ClickHouse migration 0007), for "1 error
  in Errors" on a log line.

### Logs screens (2026-11-28)

- **The search lives in the address.** `?q=` and `?period=` make any search a
  link to share; Live, Load older and the saved searches only add to that.
- **Live asks every 3 seconds for lines newer than the newest on screen**, the
  same polling the other areas use, and stops while the person scrolls down,
  as the canvas says. The list keeps at most 1,000 lines in the browser.
- **Anyone saves a search; only owners and admins turn Alert on or off or
  delete a search with Alert on**, since that is a rule that tells everyone.
- **Counts inside labels are written as "New lines: 3"** instead of plurals
  inside a client string, so the browser needs no message formatter.
- **Set up Logs reuses a source that already sends errors** ("Use for Logs",
  same key), like Product usage does with the Traffic script. The service
  name in the snippets starts as the product's address and is meant to be
  changed per service.
- **The disk estimate on step 2 comes from the last 24 hours** times the
  table's real compression, and says "at today's rate"; before any line it
  says nothing instead of guessing.

### Money engine (2026-11-28)

- **Webhooks land on the panel, not the ingest.** The canvas shows the
  panel's address, and checking a signature needs the decrypted secret, which
  only the panel and the worker hold. The gateway's own retries are the queue:
  a failed store answers 500 and the gateway sends it again.
- **Stripe is pinned to API version 2024-06-20** and a secret key (`sk_`) is
  refused, so Octadash can never charge or refund. The key needs Read on
  charges, invoices, subscriptions, products and balance (the canvas listed
  "customers count and payouts"; invoices give the product of a charge and
  balance gives the fee, so those replace them).
- **Asaas keys cannot be read-only.** Asaas has no restricted keys, so the
  "i" says to create one just for Octadash and that Octadash only sends GET
  requests with it. Asaas lists give only the day of a payment; webhooks give
  the moment.
- **Asaas does not say when a subscription ended**: Octadash keeps the first
  time it saw it ended, so churn may be off by up to an hour without the
  webhook.
- **Paddle refunds are not read yet** (they are adjustments, another list);
  Paddle revenue counts what was billed.
- **MRR uses each subscription's current price**, so a plan change moves its
  whole history. MRR movements (expansion, contraction) are on the backlog.
- **Exchange rates from Frankfurter (ECB)**, free and without a key; weekends
  take Friday's rate. A currency the ECB does not publish shows unconverted.
- **Payments failing looks at the last 15 minutes with at least 10 charges**,
  as the canvas says, so two failed cards at night do not wake anyone.
- **A failed first import (a wrong key) tries again every 15 minutes**, not
  every minute, so a bad key does not hammer the gateway.
- **Tested against the gateways' documented shapes, not live accounts.** A
  fake Asaas key reached the real Asaas sandbox and came back with its error
  message, which confirms the address and header; the rest needs a real key.

### Money screens (2026-11-28)

- **The key is checked before saving.** "Connect and import" reads the
  gateway with the key first and refuses a wrong one with the gateway's own
  message, instead of saving and failing at the first import. A fake Stripe
  key reached the real Stripe API and came back with "Invalid API Key".
- **The webhook URL exists before the connection.** The page makes the token,
  so the URL can be added at the gateway while filling the form. For Asaas,
  which has no signing secret, the page also makes the access token Asaas
  sends with each webhook; it is shown once and stored encrypted.
- **One account, several products: only one product can take "All of this
  account".** A second one must pick products or metadata, and then the "All"
  one keeps what nobody else claims. The more specific rule wins.
- **Changing a rule or a product leaving reads the account again from the
  start**, after clearing what was stored from it, so no payment keeps an old
  product. The numbers of the products it serves fill again in a few minutes.
  A product joining reads again without clearing. The last product to leave
  deletes the connection and its data; the gateway is not touched.
- **"Update keys" keeps an empty field's old value**, and a new key makes a
  failing connection try again in the next minute.
- **Margin is not on the Money table yet**: it needs Costs. The table says
  "Margin is in Costs", as the canvas does.
- **"Custom" period is not built**: Money uses the same periods as Traffic
  (Today, 24h, 7d, 30d), like the other areas.

### Costs engine (2026-11-28)

- **OpenAI and Anthropic first; AWS, Neon, Vercel and Google Cloud later.**
  Both AI reports were checked in their current documentation and answered a
  fake admin key with their own "invalid key" message. Neon's API gives usage
  (compute hours, storage), not money, so it needs each plan's prices; AWS
  Cost Explorer charges US$ 0.01 a request and needs request signing;
  Vercel's billing export is not settled. The provider contract holds them
  all; each is one file.
- **Anthropic is read through the new cost analytics report** (the old cost
  report is legacy). It refreshes about every 4 hours, so its last hours
  arrive late and a runaway shows up to 4 hours after it starts.
- **OpenAI gives days only.** Read every hour, the growth of today's total
  is that hour's spend, which is what Cost runaway looks at.
- **A shared account is divided when reading, not when storing.** Changing
  the split changes the whole history. The canvas says past months keep their
  split; that needs a frozen month table and is on the backlog.
- **Cost runaway needs at least US$ 5 in the hour** besides 3× normal, so a
  product that spends cents never wakes anyone. Traffic split counts as equal
  parts for the runaway check.
- **Costs stay in Postgres**: a few hundred rows a day per account, and
  re-reading a day must replace it, which Postgres does simply.

### Costs screens (2026-11-28)

- **Periods are This month (the default), 7d and 30d**, not Today, 24h and
  Custom as in the canvas. Providers publish days, and a budget is about the
  month, so hours and a custom range add nothing yet.
- **The budget is per product, on its own card of "Connect a cost"**, not a
  step of connecting: one product can share several connections, and the
  budget is about the product. "Forecast this month" compares the forecast of
  the products that have a budget with the sum of their budgets; when only
  some products have one, the tile says so ("2 products with a budget: $X of
  $Y") instead of comparing every product with part of the budgets. The table
  says "Forecast over budget" or "near budget" per product.
- **A fixed bill is a connection like a provider**, so it is shared and split
  the same way. Changing its amount changes every day since it started; a new
  price is a new bill from the day it changed (said under the form).
- **The split is the connection's**, the same for every product sharing it;
  changing it on one product says it changes for the others too.
- **Percent split: a product without a percent takes an equal part of what
  the typed percents leave.** Before, switching to percents and typing 50 for
  one product gave it the whole rest, since the others counted 0.
- **A project or workspace belongs to one product**; claiming one another
  product has is refused with its name. The rest can be shared.
- **No marks on the chart yet**: Cost runaway marks need the incident list in
  this loader; the emergency still shows in the strip and the timeline.

### Overview and product page: Sign-ups, Revenue and Costs (2026-11-28)

- **The Overview gets the Sign-ups, Revenue and Costs tiles and the Sign-ups,
  Revenue · MRR and Margin columns** of the panel canvas, each only where some
  product uses the area (set up, or with sign-ups, a gateway or a cost), as
  the other areas do. The chart gets Sign-ups and Revenue tabs.
- **Costs are by whole days**, so with 24 hours the tile reads "Costs today"
  and compares with yesterday; it has no chart tab, since a day per point
  does not fit the hourly chart.
- **Margin per product is the Costs page's margin**: revenue from Money less
  costs, over the same days.
- **The product page shows real numbers for Usage, Money, Costs and Logs**
  once they receive data, instead of the "Example" card: sign-ups against the
  period before; revenue and MRR; cost and margin; lines, errors and warnings
  with bars over the period (the numbers say it, the bars only draw it).
- **Money's "Margin is in Costs" is now a link** to the Costs page of the
  same scope.

## Morning review, 2026-11-28

The maintainer reviewed the night's decisions that change the product or its risk.

- **A change to a cost split holds from that day on.** Every change to a
  connection's split or to a product's part keeps a copy of the whole
  division from that day, in the organization's time zone
  (`cost_split_history`); each day of cost is divided by the version of its
  day. Past months keep their margins, as the Costs canvas said. Costs read
  back from before the connection existed use its first version. Existing
  connections got their current division from the start.
- **The Money form says what each key can do, in the open**, not only in the
  "i": Stripe takes restricted keys only, Paddle keys get Read only, and an
  Asaas key can also charge (Asaas has no read-only keys), shown as a warning
  before the key is pasted.
- **PostHog compatibility covers events in v1.** Click autocapture, person
  profiles and heatmaps go to the backlog as per-product options, off by
  default; session recording is its own module after v1, since it needs file
  storage (S3 or MinIO), masking and retention.
- **A new issue can send a message, as an optional rule off by default.** The
  error spike stays the emergency.
- **"New issue" is a notice, not an emergency.** Its rule is "Send a
  message" or "Off" (no signal) and starts off. Each new issue is kept as an
  incident so channels, grouping and the message record work as for
  emergencies, but notices are left out of the strip, the timeline and every
  list of emergencies, and close themselves once sent. New issues in the same
  minute go out as one message per channel, never mixed with an emergency.
- **A rule set to Off is no longer faded**: the faded text failed AA contrast,
  and the level toggle already says Off.

## Money for one-off sales (2026-11-28, maintainer)

- A product sold one purchase at a time (one-off sales, credit packs) showed MRR, new subscriptions and churn at zero.
- Money now reads how each product is paid for from the last year of sales: subscriptions only, one-off only, or mixed. No setting.
- One-off: Revenue, Customers who paid, Bought again (paid before the period too), Average sale and Failed payments. MRR and churn are hidden and come back by themselves when a subscription arrives.
- Mixed: the subscription numbers stay, and Revenue says how much was recurring and how much one-off.
- Credit packs count as revenue when bought. How much credit was used is not in the gateway; it would come from a Product usage event (backlog).

## Empty pages that teach (2026-11-28, maintainer)

- An area with nothing yet says what it gives, shows an example of the page marked as an example, and offers the shortest next step for where the product stands. Errors is the first; the other areas follow the same model.
- Errors, one product: never sent an error, so one click on where the code runs makes a source (Site for the script) and shows its code, a test error and a live wait. A product with a source that sends something else gets "Use {source}" first.
- Errors, several products: before any sends, a table of products with each one's next step, quickest first. Once one sends, the issue list takes the page and the table folds into "N more products can send errors" at the end.
- Sent before, nothing now and nothing open: "No errors in the last 24 hours", with the last error, a wider period and the resolved issues, instead of a page of zeros.
- A zero is only real if the source is alive: each source set for Errors shows whether it sent any data (page view, event, log or error) in the period. One that sent nothing gets a warning, since its zero may be only silence.
- Money, Costs and Uptime follow the same model. Money and Costs show the connect form on the empty page itself, after "use an account another product already has" when there is one. Uptime starts from the site address and one click (a site monitor every minute); /health, heartbeats and other intervals stay in the full form.

## Received data, 2026-11-28

- **Nothing received is thrown away** (asked by the owner). Data no area reads
  yet goes to the ClickHouse table `received`, masked, for 30 days
  (`OCTADASH_RECEIVED_RETENTION_DAYS`). A kind nobody has seen is kept by
  default. Every discard has a reason in `DISCARDS` and a `dropped:` count.
- **PostHog `$exception` goes to Errors**: it was refused before. The other
  events that are not product events, and `/engage/`, go to `received`.
- **File storage is the fourth bundled store** (decided by the owner):
  replays, attachments and profiles go to an S3-compatible store that ships in
  the compose and is managed by Octadash (generated password, bucket created on
  start), with no size limit beyond the request's. `.env` can point to an
  external S3 or R2 instead. Retention is applied by Octadash, not by bucket
  rules, so it behaves the same on every store.
- **Garage, not MinIO or SeaweedFS.** MinIO's community edition went into
  maintenance in December 2025 and was archived in 2026, with no official
  Docker images since October 2025. Garage is one binary with embedded
  metadata, built for small servers, stable at v2 and in production since
  2020; its gaps (versioning, bucket policies) are features Octadash does not
  use. SeaweedFS covers more of S3 but runs several processes even on one
  node. Garage is AGPL, like Octadash. Its memory and image size are measured
  in the load test before the first release, not assumed.
- **No fifth store.** Log search, metrics and vector search fit in
  ClickHouse; the queue fits in Valkey (Kafka only for the cloud at high
  volume). A Chromium for uptime screenshots would be an optional profile.
- **Still left out, on purpose**: personal data (masked), areas marked "I
  won't use this" (counted on the card), `/flags` and config requests (no
  data). Gateway and AI cost data is read from the provider, which keeps it,
  so fields Octadash does not read today can be read again later.
- **Traces are kept before their screen**: OTLP spans, Sentry transactions and
  Sentry spans go to `spans` (OpenTelemetry's shape), 14 days by default
  (`OCTADASH_TRACE_RETENTION_DAYS`), shorter than received data because spans
  are the largest stream. Sentry logs go to Logs.
- **Metrics are kept before their screen**: every OTLP metric type goes to
  one table, `metrics`, 30 days by default (`OCTADASH_METRIC_RETENTION_DAYS`).
  Points are small, so they keep longer than spans; a product's own setting
  comes with the Metrics area.
- **The whole error event is kept**, masked, next to the columns the screens
  read. Cookies are now masked by name everywhere (logs included).
- **Uptime keeps what each check learned** (resolved address, redirects,
  https redirect, certificate issuer and trust, the failed answer) and a
  heartbeat keeps the output its job posts, the last 100,000 characters.
- **Masking scans long lines once**: the e-mail patterns used to try every
  position of a long line with no spaces (a token, a minified bundle), which
  took seconds on 100 KB. Found while keeping heartbeat output.

## Uptime is "Disponibilidade" in Portuguese (2026-11-28, maintainer)

- "No ar" read as a status, not as an area beside Tráfego, Uso, Erros and Logs. The area is now Disponibilidade in Portuguese and stays Uptime in English, in the panel, the docs and octadash.com.
- The status words stay: a monitor is "no ar" or "fora do ar", and the Overview tile says "9 de 10 no ar agora".
- A tile whose label is the area's own name shows the name once.

## File storage, 2026-11-28

- **Garage v2.5.0, started with `--single-node --default-bucket`.** Since v2.3
  Garage makes its layout, key and bucket from environment variables, so the
  compose needs no setup container and Octadash needs no admin token. v2.6.0
  came out four days ago; v2.5.0 (a month old) is pinned. The image is about
  28 MB compressed (Docker Hub); its memory is measured in the load test.
- **SQLite for Garage's metadata, with a snapshot every 6 hours.** Garage's
  docs recommend LMDB for clusters of two or more nodes and warn it can break
  after an unclean shutdown; one node has no other copy to rebuild from.
- **Settings in `.env`, not in the panel.** The store is reached by the ingest
  and the worker before anyone signs in, like Postgres and ClickHouse, and
  changing it moves where data goes. The panel shows the status and how to
  change it.
- **What is a file**: Sentry attachments, replays and profiles always, PostHog
  `$snapshot`, and any other item over 1 MB. The rest stays in its
  `received` row, where ClickHouse searches it.
- **Files are masked like rows** (JSON and text); bytes are kept as sent, as
  they were in base64 before.
- **The ingest writes the file before answering**, never through Valkey, so a
  20 MB attachment does not sit in memory. Storage down: under 1 MB stays in
  the row, over it is counted (`storage_unavailable`) and logged.
- **Sentry envelopes up to 20 MB** (were 10 MB), 40 MB unpacked: the default
  attachment limit of most Sentry SDKs. More would let a few uploads at once
  fill the memory of a small server.
- **20 GB limit by default** (`OCTADASH_STORAGE_LIMIT_GB`, 0 for none). With no
  limit a burst of replays could fill the disk Postgres and ClickHouse share.
  Past it, whole days go, oldest first, never today, each counted per product
  (`dropped:file`, `storage_limit`). Files follow the retention of the rows
  that point to them (`OCTADASH_RECEIVED_RETENTION_DAYS`).
- **Where the panel warns**: a page under Settings > This install, a banner on
  settings pages for owners (not set, not answering, almost full at 90%) and a
  red bar in the emergency strip while storage does not answer, since files
  are being lost.
- **Keys start with the day** (`files/<day>/<org>/...`) so retention lists a
  handful of folders instead of every file. The cloud counts quotas per
  organization from the `received` rows, not by listing.
- **CI starts the dev compose's Garage** and runs the S3 client against it, so
  the bootstrap and the signing are tested for real.

## Settings follow the picker, and @octadash/node (2026-11-28)

- **Three kinds of settings, one place each.** The sidebar's settings item is
  the chosen product's or group's, and is not shown for All products. Octadash's
  own settings (members, channels, organization rules, updates, the install)
  are in the account menu at the top right, as on Vercel and Sentry.
- **Errors asks where the code runs first** (browser or server), then the
  language. Next.js is in both lists, since one SDK covers the page and the
  server. The docs show the same two lists.
- **@octadash/node is MIT**, not AGPL like the rest: an SDK is linked into the
  customer's own code, and AGPL there would keep people from adopting it. One
  file, no dependencies, Node 18+. It retries a few times when the ingest does
  not answer, which is the part of "upgrade without losing data" an SDK can do.
  Published from a `node-v*` tag by `.github/workflows/publish-node.yml`, which
  needs the `NPM_TOKEN` secret. Set up keeps showing the Sentry SDK and the HTTP
  call until the package is on npm.
- **No "Octadash wrapper" for AI cost** (approved by the owner). AI cost reads
  OpenTelemetry `gen_ai` spans and PostHog `$ai_generation` events, which the
  usual AI SDKs already send. A wrapper of our own would be one more package to
  keep in step with every provider's SDK.
- **MCP server without the SDK.** The panel answers MCP itself at
  `/api/mcp` (JSON over HTTP, no session): four methods, read-only tools, so
  the official SDK and its session and stream handling would add more than it
  saves. Tokens are per organization, read every product and are revoked in
  Octadash settings > API tokens.
- **Token scopes item by item** (asked by the owner, as PostHog's API keys).
  Each token gives every item no access, read or write; delete is a separate
  permission, off by default and only where it can write. Presets "Read only"
  and "Setup with AI". Tokens made before read everything. The MCP server lists
  only the tools a token's scopes allow, so whoever makes the token decides
  what the assistant can do.
- **The setup skill lives in its own repository**, `octadash/skills`, as
  Sentry (`getsentry/sentry-for-ai`) and PostHog (`PostHog/skills`) do: the
  Agent Skills format (a folder with `SKILL.md`) installs in Claude Code,
  Codex, Cursor and others with `npx skills add octadash/skills`, and the same
  repository is a Claude Code plugin marketplace. MIT, like `@octadash/node`.

## Octadash settings back in the menu (2026-11-28)

- **Three settings, each with its own place in the sidebar** (corrected by the
  owner). "Octadash settings" sits at the bottom of the menu at all times. With
  a product or a group chosen, a line and "Product settings" or "Group
  settings" follow the areas. All products shows only the bottom one. The
  account menu keeps its shortcut too. Replaces the entry above that moved
  Octadash's own settings to the account menu only.

## Errors: retention per product and MCP tools (2026-11-28)

- **Retention is a product setting, one row per area.** Product settings has a
  "Data kept" card with Errors (30, 90, 180 or 365 days; 90 by default) and
  Logs (the same choice as Logs > Set up). Each event keeps the days its
  product had when it arrived and the table's TTL reads them, as logs already
  did. A shorter choice deletes older events at once; issues stay listed.
  Areas join the card as their retention becomes a setting.
- **Errors MCP tools are read-only for now**: `list_issues` and
  `issue_details`. Resolving or ignoring from an assistant waits for a reason
  to: it is a team decision that the panel records with a name.

## Product usage: retention, Sign-ups dropped and MCP (2026-11-28)

- **One retention for the `events` table.** Traffic and Product usage read the
  same events, so "Data kept" has one row for both: 3, 6, 13 or 25 months, 13
  by default (this month against the same month last year). It is stored as
  `events` in `project_area`, a name the area lists leave out. Rows carry
  their retention as errors do; the new TTL is not applied to old parts at
  once, since they already end on the same date.
- **A shorter retention also shortens what stays.** Choosing less deletes
  older events and errors now and gives the newer ones the shorter retention
  (an `UPDATE` of `retention_days`, which the TTL reads), so nothing outlives
  the choice. Logs keep their retention in the partition key and cannot be
  updated that way: newer lines still end on the date they arrived with.
  Backlog: a nightly sweep for logs.
- **The first signal is Sign-ups dropped**, as the canvas planned. Expected =
  shape × level over the last 24 hours, checked every hour: the level is the 7
  days before, the shape the part of a week those weekday hours held over the
  4 weeks before. It needs 4 weeks of sign-ups, 30% under and 10 expected. It
  reads the standard sign-up names; a product's own sign-up event waits for a
  setting. Only drops are flagged: more sign-ups than expected is not a
  problem to look at.
- **Signals show where they belong**: a note on top of Product usage, the
  signal's own page, TV mode and the MCP. The Overview's signals strip comes
  with the daily summary.

## AI cost from the app's own calls (2026-11-28)

- **Model calls become rows of their own** (`ai_calls`), read by the worker
  from OpenTelemetry `gen_ai` spans and PostHog `$ai_generation` and
  `$ai_embedding` events, which stay where they were (`spans`, `events`). Spans
  are kept 14 days; the calls 13 months, like other cost data.
- **Prices come from LiteLLM's list** (MIT, regenerated by
  `packages/integrations/scripts/ai-prices.mjs`), the list most tools use,
  rather than one Octadash would keep by hand. Cached tokens are priced at
  their own rate; a cost the app sent wins; a model the list does not have
  keeps its tokens with no cost. The list updates with each Octadash release.
- **An estimate beside the bill, not a second bill.** The bills of connected
  AI accounts stay the total in Costs; the calls table shows which product and
  model spent it, in US dollars at list price. Using the calls to split a
  shared account's bill is a later step (a split "by measured use").
- **Agent and tool spans are not counted** (`invoke_agent`, `execute_tool`...),
  since they wrap the model calls that are.

## Daily summary (2026-11-28)

- **On by default, at 08:00 in the organization's time zone, to every enabled
  channel.** It is the one message that says "all is well" on quiet days, and
  e-mail is already one of the channels. An owner or admin turns it off,
  moves the hour or picks channels in Alert rules, above the rules.
- **It reports the whole day before against the day before that**, not the
  last 24 hours: a full local day reads the same at any hour it is sent.
- **One block per product, only with the areas it uses**; products with
  nothing that day share one line, so ten products fit a phone notification.
  Emergencies and signals still open go first: the summary is where a signal
  reaches the inbox.
- **Infra cost is not in it yet.** Provider bills arrive a day or more late,
  so "yesterday" would read as zero. AI calls (priced at once) are in.
- **A day is sent once**: claimed in `daily_summary` before the messages go.
  A worker down at the hour still sends within 3 hours; later, the day is
  skipped rather than arriving in the afternoon.
- **Webhooks get `"type": "summary"`**, so a receiver can tell it from an
  alert. Each channel's delivery is recorded like an alert's, so a failing
  channel shows on Channels.

## AI apps connect with the address alone (2026-11-28)

- **The MCP server uses OAuth, as the MCP authorization spec asks.** The person
  pastes only `https://.../api/mcp` in Claude, ChatGPT, Cursor or VS Code; the
  app finds the sign-in, opens Octadash, and the person approves it. Copying a
  token was the hardest part of connecting, and the step most people stopped at.
- **Built by hand, not with a Better Auth plugin.** Better Auth 1.7 has no MCP
  or OIDC provider plugin; the part MCP apps use (code flow with PKCE, refresh,
  dynamic registration, client ID metadata documents) is small and lives in
  `packages/db/src/oauth.ts` and `apps/web/src/server/oauth.ts`.
- **An approved app is a token row.** Same scopes, same list, same revoke as a
  manual token, plus `client_id`, a one-hour access token and a refresh token
  that rotates and lasts 60 days from its last use.
- **Owners and admins approve**, like they create tokens. Read only is the
  preset the screen starts from; the item-by-item table opens on request.
- **The token in the address (`/api/mcp/oct_...`) is gone.** Addresses end up
  in logs and history; a connection made that way must be made again with the
  address alone. The manual token stays, in the Authorization header only, for
  scripts and CI.
- **Redirects**: https, `http` to this computer on any port (RFC 8252), or an
  app scheme (`cursor://`); never `javascript:`, `data:` or `file:`. App
  metadata documents are read only from public https addresses, small and with
  a timeout.

## Everything the panel does, through MCP (2026-11-28)

- **Parity with the panel.** Each button gets a tool that does exactly what the
  button does (same database call, same checks). It ships in three parts:
  setup (products, groups, areas, sources, keys, monitors), operation (alert
  rules, summary, emergencies, issues, key events, funnels, saved searches,
  retention), then accounts and settings (money, costs, channels, members,
  invitations, organization).
- **Left out on purpose**: what belongs to the person (sign-in, password,
  language, switching organization, their own name), what would let a token
  raise its own power (making or revoking tokens, approving apps), deleting or
  creating an organization, and notices that only exist on screen.
- **Secrets stay out of the chat.** Connecting Stripe, an AI provider or a
  channel with a token returns the exact panel page where the person pastes
  the key; the assistant then checks that it connected. A key typed in a chat
  ends up in the AI app's history.
- **Deleting is a separate permission** (off by default). Deleting a product
  also asks for its name again, like the panel.
- **The "Setup with AI" preset now writes monitors too**, so an assistant can
  watch the addresses it found in the code. It still deletes nothing and
  cannot rotate keys. Apps approved before keep their old permissions;
  disconnecting and connecting again picks the new preset.

## MCP operation tools act as a person (2026-11-28)

- **A token acts for whoever made it or approved the app.** Taking an
  emergency, a note, closing one, taking an issue or marking a key event
  records that person, as the panel does.
- **It stops when that person leaves or stops managing.** Each call checks
  that the token's creator is still an owner or admin of the organization;
  before, a removed admin's approved app kept working until it expired.
- **Shortening how long data is kept needs Delete.** A shorter choice deletes
  older data at once, so `set_data_kept` asks for Delete on the items the data
  belongs to (events: traffic and product usage).

## Accounts and settings through MCP (2026-11-28)

- **Secrets go to the panel, never the chat.** Connecting Money or Costs with a
  key, adding a channel or changing its token, the watcher's address and TV
  links are done by the person in the panel; `panel_page` gives the assistant
  the exact page to send. Everything around them (which products take a
  connection, splits, fixed bills, budgets, channel names, tests, deletes,
  region) is a tool.
- **Members and invitations stay in the panel.** A leaked token that could
  invite an admin would turn into an account that outlives the token's
  revocation, the same escalation that keeps token making out of MCP. The
  assistant can list members and roles and send the person to the page.

## Publishing @octadash/node (2026-11-29)

- **Run by hand, trusted by npm.** The publish workflow also runs from Actions
  (Run workflow), since sessions here cannot push tags. It refuses a version
  already on npm, packs with pnpm (so `publishConfig` points exports at
  `dist`) and publishes the tarball with npm 11, which uses trusted publishing
  (OIDC) once npm trusts `publish-node.yml`. The `NPM_TOKEN` secret only covers
  the first release; after it, the token can be deleted, because npm limits
  tokens that bypass 2FA from January 2027.

## Usage cost and customers (2026-11-29)

- **One generic `$cost` event, not a connector per provider.** The critical
  products already know the price of each use (Google Maps per SKU, phone
  minutes, WhatsApp, search APIs), so the app reports it: provider, item,
  quantity, unit, amount or unit price, currency, customer, and every other
  property as tags. It goes through the event pipeline every SDK already
  reaches (`/o/v1/events`, PostHog `capture`), into `usage_costs`; the event
  stays in `events`. A bill connector for one of those providers will take
  the days it covers, as AI bills do with model calls.
- **Exact amounts.** `amount_micros` keeps millionths of the currency the app
  sent; conversion to the organization's currency keeps fractions of a cent
  for reported costs (`convertMinor(..., exact)`), so a sum of many tiny uses
  is never rounded away.
- **The customer is the app's, matched to the gateway by id.** `$customer`
  on `$cost` and AI calls (`octadash.customer` on spans). Revenue per customer
  comes from payments whose gateway customer id is the same string, so the
  docs ask for the gateway's id; a customer with cost and no payment shows as
  "no revenue with this id". Only what apps report splits by customer: bills
  and fixed costs stay per product. The table lists only customers some app
  named, least profitable first, 100 at most.
- **A customer is not a person.** `$customer` and `$customer_name` are kept as
  sent (they are business ids), except values that look like an e-mail or a
  document number, dropped at the door like any personal property.

## Shared gateway accounts and app clients (2026-11-29)

- **A fourth rule, "by the customers the product names".** An account shared
  by products whose metadata holds internal ids (an Asaas external reference)
  could not be split. Each product now can take the payments of the customers
  it names with `$customer` on any event, read by the worker before each sync
  (400 days of names). It sits between "only these products" and "all", so a
  product with "all" keeps what nobody named. Payments of a customer named
  later count from its next payment, or when the rule is saved again (which
  reads the 12 months again, as any rule change does).
- **HTTP libraries are bots only when they load a page.** `python-requests`,
  `okhttp`, `curl` and the like stay bots for page views, but an event sent by
  a server or an app is what it says. Requests without a browser still keep no
  user agent for the visitor hash; an app's own client (CFNetwork on iOS,
  okhttp on Android) and PostHog's `$os` and `$device_type` give the system and
  device.
## OpenAI costs by API key (2026-11-29)

- **A key is a finer tag under its project.** OpenAI's Costs API groups by
  `api_key_id`, so costs are read per project and key and tagged
  `project/key`, with the exact amount OpenAI bills (no estimate from tokens).
  Claiming a project still takes all its keys; a key claimed by another product
  goes to that one, the closer claim. Accounts with one project and a key per
  product split without reorganizing. OpenAI connections import their 90 days
  again so past days have keys too.

## Event alerts (2026-11-29)

- **A fixed limit, beside the alerts that learn normal.** Error spike, key
  event stopped and sign-ups dropped compare with history; some things must
  fire the first time (a failed tool call, no order in 6 hours). An event
  alert is one event, conditions on its properties (all true), a count or the
  total of a number property, at least or fewer than a number, a window from 1
  minute to a day. Its own table (`event_alert`), not params on a rule: an
  organization has as many as it needs.
- **One product or every product, each on its own.** An alert for every
  product opens one emergency per product that crosses it, never one for all.
  Each alert says whether it is an emergency or a signal; the "Event alert"
  rule can only lower that (off, or signal for all) and picks the channels.
- **Counted from when it was turned on.** Like log alerts, events before the
  alert existed (or before its last change) never fire it, so saving one does
  not open an emergency about the past. "Fewer than" also waits one whole
  window, and for every product looks only at products that sent the event in
  the last 7 days, so a product that never sends it stays quiet.
- **Bots left out**, like key events. Numbers sent as text ("5") count as
  numbers; "is" matches `true`, `false` and numbers as the app sent them.

## Metrics and metric alerts (2026-11-29)

- **Metrics are a tab of Logs, not an area of their own.** Both arrive over
  OpenTelemetry with the same key and the same Set up, and the people who read
  one read the other. `/p/[slug]/logs/metrics`, with the period picker of Logs.
- **The kind picks the reading.** A gauge (or a sum that goes up and down) reads
  as average, minimum, maximum or last; a monotonic sum as increase or per
  second; a histogram or summary as sum over count or how many. A series is one
  combination of service, attributes and resource; cumulative counters become
  deltas per series and a restart counts from zero, so a deploy never reads as
  a drop. Several workers' queues add up under "last".
- **A metric alert is a reading over a window, not a count of minutes.**
  "Above 1000 for 10 minutes" is the minimum of the window above 1000, "nothing
  for 15 minutes" the maximum below 1: one query a minute, no state between
  runs. Above and below are strict.
- **One emergency per group, up to 50.** An optional key (`queue`,
  `host.name`) watches each value on its own, so one stuck queue opens its own
  emergency and the others stay quiet. Without it, one per product.
- **Waits one window after it is turned on or changed, closes with no point.**
  Like event alerts, it never opens about the past. A metric that stops
  arriving closes the emergency, since there is nothing left to compare; a
  stopped sender is the job of a heartbeat or an alert with "below".
- **Retention shown from the same variable.** The panel reads
  `OCTADASH_METRIC_RETENTION_DAYS` too, so the screen says how long points are
  kept; until each product has its own setting it is set on web and worker.

## Source maps (2026-11-29)

- **Sentry's upload protocol, not a new one.** The critical products already
  build with `sentry-cli`, `withSentryConfig` and the React Native SDK. Octadash
  answers the chunked upload (options, chunks, assemble) and the release calls,
  so the change is `SENTRY_URL` and the token. Checked with sentry-cli 3.8.2:
  upload, `--wait`, a second upload that sends nothing, releases, set-commits,
  finalize and deploys.
- **The upload API lives in the ingest.** It is the DSN's host, the address
  people already have, and it has file storage in every compose; the panel does
  not. The org in the path is ignored: the token says which organization.
- **An API token with write on Errors.** No new kind of credential. Set up
  Errors makes one that can do nothing else; the ingest reads tokens only
  (cached a minute, `last_used_at` not touched), like ingest keys.
- **The worker does the heavy part.** Chunks go to storage at once; the bundle
  is put together and unpacked from the `uploads` stream, one at a time
  (bundles up to 256 MB). A bundle that cannot be read is marked `error` and
  sentry-cli shows why; an `assembling` state older than 15 minutes is queued
  again.
- **Mapped before grouping.** Frames are mapped in the worker before the issue
  is found, and the issue is grouped again from the source, so every build of
  one bug is one issue and the list names the real function and file. Only
  organizations that uploaded anything pay for the lookup.
- **Kept outside `files/`.** Maps are not trimmed by the storage limit (a build
  in production needs its map however full the disk is); instead an upload no
  error used for 90 days is removed. Release calls go to `received` until an
  area reads releases.

## A service that stops sending (2026-11-29)

- **One check for logs, traces and metrics together.** A service is its
  `service.name`; a worker that logs little but exports metrics every minute is
  alive. Rows with no service name are not watched (no name, nothing to say).
- **Last seen by arrival, in Valkey.** The worker marks each service of each
  batch it writes (one hash field per service, one write per batch), so the
  check every minute reads one hash and never scans ClickHouse. Arrival, not
  the time inside the data, so a late exporter still counts as alive.
- **The normal from the same hour of the last 7 days.** Minutes with data in
  the hour around this time on each of those days, read from ClickHouse once an
  hour and only for those 7 hours. The wait is the time 3 of those minutes take,
  never less than 10 minutes: a worker fires after 10, an hourly cron after
  about 3 hours, a service never heard at this hour never fires.
- **Gone after a day.** A service not heard for 24 hours counts as renamed or
  removed and never opens one; after 8 days it is forgotten. A deleted product's
  services are skipped.
- **A close by hand is respected.** Closed by a person (a service removed on
  purpose), it does not open again until the service sends; a close by the
  check itself does not count, so a service that comes back and dies again
  opens a new emergency.
- **The rule's number is `missed`, not `expected`.** It counts minutes with
  data, not events, so the panel says it in those words.

## One event split by a property (2026-11-29)

- **A page per event, not a builder.** Product usage lists events; one opens
  its own page (`/usage/event?name=...`) with the period, the source, the
  filters and the split in the address, so a link shows the same thing. One
  product, a group and every product read the same way.
- **Filters are the event alerts' filters.** The same properties, ops and
  query (`filterSql`), so what the page shows is what an alert on it counts.
- **Missing apart from empty.** A value is kept as text with a mark: missing,
  an empty string and `false` are three different rows, and a missing row opens
  the event filtered by "is missing".
- **8 lines, 50 values, the rest as "other".** The chart draws the 8 most
  common values plus one "other" line; the list names 50 and says what the rest
  add up to, people counted once.
- **Per hour, per day past a week.** The bucket follows the period, as in
  Traffic.
- **Properties from the latest 5,000 events.** What the page offers to filter
  and split by is read from recent events, the app's own first and the SDK's
  `$` ones after, so it never scans the whole history.
- **The same in the MCP.** `event_breakdown` answers the same question with the
  same numbers.

## TCP and UDP monitors (2026-11-29)

- **Two kinds, one choice.** `tcp` and `udp` are kinds of their own, so rules,
  alerts and the board read them like any monitor; the form shows one "TCP or
  UDP port" choice with the protocol under it. The target lives in `url` as
  `tcp://host:port`, so everything that shows, groups or diagnoses monitors by
  address keeps working.
- **UDP sends and waits.** UDP has no connection: the monitor sends a message
  and is up when anything answers (with the keyword, when given). A closed port
  comes back as "unreachable" on the connected socket; silence is down too. SIP
  gets a ready OPTIONS (fixed ids are fine: checks are further apart than a SIP
  transaction lives) expecting `SIP/2.0`.
- **TCP is up on connect.** A message and a keyword are optional and check the
  service behind the port (Redis `PING`/`+PONG`, an SMTP `220` banner), which
  also covers mail servers without a kind for each.
- **Line breaks go out as CRLF.** Text protocols expect it, and nobody types a
  CR in a form.
- **Text on the page for sites and /health.** "Must contain" or "must not
  contain", read from the first 64 KB (only when a keyword is set, so plain
  checks stay at 4 KB). "Must not contain" is only for pages: on a port it
  would mean waiting for the whole timeout every time.
- **Same address rules.** Ports resolve like sites: private addresses are
  refused unless `OCTADASH_UPTIME_ALLOW_PRIVATE`. Ping (ICMP) needs raw sockets
  and stays in the backlog.

## Traces shown (2026-11-29)

- **A tab of Logs, not an area of its own.** Traces come over OpenTelemetry
  with the same key and address as logs and metrics, and the people reading
  them are the ones reading logs. Logs gets Lines, Metrics and Traces.
- **A request is its entry span.** The root of the trace, or a server or
  consumer span: where a request entered a service. A trace crossing an API and
  a worker counts once in each, so the worker's job shows as an endpoint of its
  own.
- **Endpoints by time in all.** The table puts first the endpoint that costs
  the most time in all (slow times frequent), the one worth speeding up first;
  p50, p95 and slowest sit beside it. A request failed when its entry span has
  the error status or answered 5xx.
- **One trace reads across the organization.** A trace id is global, so its
  page reads every product of the organization: an API in one product calling a
  worker in another shows as one waterfall, each step saying its product.
- **The waterfall is plain HTML.** Each step is a `<details>`: it opens with
  the keyboard, a screen reader hears "starts at, takes", and the page needs no
  client code. A trace past 2,000 spans shows the first ones and says so.
- **Linked by trace id.** The log lines and errors with the same id sit under
  the waterfall; a log line and an error event link to the trace. The address
  carries when the request happened (`?at=`) so the read stays to two days.
- **Health checks hidden, as in lines.** The same paths and the monitor's
  User-Agent, by span name and HTTP attributes; **Show** brings them back.
- **Retention in the panel too.** `OCTADASH_TRACE_RETENTION_DAYS` is read by
  the panel to say how long spans are kept and limit the period picker.
- **Same in the MCP.** `traces` gives the endpoints and the slowest requests;
  `trace` gives one trace whole, its log lines and its errors.

## Prices and free tiers of reported usage (2026-11-29)

- **Never guessed.** The unit price and the free tier of each provider's item
  come from the person, or from their AI app reading the provider's price list
  (`set_usage_price` over MCP, now part of the Setup with AI preset as Costs:
  write). Octadash ships no price list of its own for these providers.
- **The app sends list price, Octadash takes off the free tier.** The app keeps
  reporting every use; a use sent without `$cost_amount` is kept (`priced` 0)
  and the unit price set in Costs prices it. A use sent with an amount keeps it.
  Costs shows both numbers: list price (what the uses are worth) and cost (what
  the provider charges); spend, margin and forecast use the cost.
- **The free tier belongs to the provider account.** Providers count every
  project of a billing account together (Google Maps does, checked on its price
  list on 2026-11-29), so one price lists the products sharing the account
  (empty: every product), and a product cannot have two prices for one item.
- **First uses free, in day order.** As the provider bills it, the first units
  of a period are free whoever made them; one day shared by products is divided
  by their units. A credit pays what the free units left. Cost per customer
  stays at list price: a free tier is the account's, not a customer's.
- **History without rewriting.** A change is a new version from the start of
  the period it falls in; closed periods keep their terms. MCP can record a
  past change with `from`.
- **One unit price, no volume tiers yet.** Tiers above the free tier (Google
  charges less past 100,000 a month) are in the backlog; the person sets the
  price of their range.
- **Free tier alert.** A signal by default (the rule can make it an emergency):
  one when the period reaches the price's warn percent, one when it runs out,
  each on the product that used the most. The first closes quietly when the
  second opens; the second closes with a message when the period renews.
- **An estimate until the bill.** Bill connectors (Google Cloud Billing) stay in
  the backlog and will take over the days they cover.

## Containers and deploys from Coolify (2026-11-29)

- **Read from the platform, never acting on it.** A Coolify connection takes a
  read-only token and reads `/resources`, `/deployments` and each app's
  deploys every minute. Octadash never deploys or restarts: a safe action on an
  emergency stays in the backlog, run only on a person's click.
- **The connection belongs to the organization; each item gets a product.** One
  Coolify runs many products, so the person (or their AI app with
  `set_container_product`) picks the product of each app, service and
  database, one by one or a whole Coolify group at once. An item with no
  product opens nothing: test apps and forgotten databases wake nobody.
- **Only what moved is written.** Each read compares with the last one and saves
  the items that changed and an event per change (state, restart, deploy,
  added, removed). A quiet minute writes nothing; the connection is marked
  read at most every 5 minutes. The first read records how things are, with no
  events or emergencies, and keeps the last 10 deploys of each app.
- **Secrets never kept.** `/resources` returns passwords and environment
  values to a token that may read them; only the fields Octadash shows are
  taken.
- **Down means it was up.** "Container stopped" opens when an item that was
  running stops, is partly stopped or fails its health check, and not while a
  deploy runs on it or right after one ends. It waits the rule's minutes (2) as
  "Monitor down" does, and closes when it runs healthy again.
- **Restarts are the platform's count that grew.** Coolify resets its count on
  a deploy, so only a count that went up is a restart. "Container restarting"
  opens at 3 in 15 minutes or when Coolify gives up, and closes after 15
  minutes without one with the item running.
- **A failed deploy is a signal.** The version before keeps running, so nothing
  is down; a later finished deploy closes it.
- **Deploys shorter than a minute.** The list of running deploys misses them,
  so each app's last 3 deploys are read again every 30 minutes, and right
  after a deploy seen running ends.
- **Removed items keep their history** and close their emergencies without a
  "back up" message.
- **CPU and memory per container are not in Coolify's API.** They come later
  with the OpenTelemetry Collector's Docker stats, as metrics.

## Errors counted once with the script and a Sentry SDK (2026-11-29)

- **The script steps aside on its own.** A page with the Octadash script and a
  Sentry SDK sending to the same Octadash reported each uncaught error twice.
  The script now reads the Sentry SDK's client on the page (versions 7 to 11,
  through `window.__SENTRY__`) at each error and skips its own report when the
  DSN has the source's key or the ingest's host. A Sentry SDK sending
  elsewhere changes nothing, so no error is lost while someone still has
  Sentry. Handled errors (`octadash.captureException`) always go.
- **`data-errors="off"`** stops the script's automatic reports. Projects had
  added it expecting this; it was ignored until now.
- **No dedupe in the ingest for now.** The script is the only side that knows
  both are on the page; a dedupe in the ingest would have to guess from type,
  message and time and could merge two real errors.
- **Served without indentation and comment lines** to stay under 5 KB.
- **Set up Errors for apps** opens a mobile source on React Native, with a tab
  for `@sentry/react-native` (only the DSN changes) beside `@octadash/react-native`.

## RevenueCat in Money, from its webhook (2026-11-29)

- **The webhook is the source.** RevenueCat's API v2 lists customers and each
  customer's subscriptions, but no payments and no prices per period, so a
  12-month import would mean one call per customer and still miss the amounts.
  Money counts from the first webhook on (`webhookOnly`): purchases and
  renewals as paid with the store commission as the fee, refunds (cancellation
  by customer support), failed charges (billing issue), past due, expired and
  paused. Turning off renewal changes nothing until the period ends. Trials
  are not money until they pay. Sandbox events are not money; they still mark
  the webhook as received.
- **Every checked webhook is kept** (`money_events` in ClickHouse, for every
  gateway). For RevenueCat it is the only copy of the data, so a rule change or
  a product leaving the account reads the kept webhooks again instead of
  deleting what cannot be imported. They go only when the account is removed.
- **Read-only key.** A secret key v2 with Read only on Customer information and
  Project configuration: it checks the account, lists the products (store ids)
  for "Only these products" and asks when a subscription started when a
  renewal arrives first. The answer is kept with the webhook, so reading again
  calls nothing.
- **A price is kept when an event does not say it.** Subscriptions keep the
  earliest start, the first end and the last price above zero seen (for every
  gateway), so an expiration without a price still counts its MRR as churned.
- **Authorization header, not HMAC.** RevenueCat sends a fixed Authorization
  header on every plan; Octadash makes the value (like Asaas's access token)
  and the account can make a new one in Update keys. Creating the webhook
  through the API would need a read and write key, so it is added by hand.
- **Taxes are not subtracted.** RevenueCat only estimates them per country.
- **Also fixed:** removing a payment account also removes its kept webhooks.

## RevenueCat: a product takes its apps (2026-11-29)

- **By app is a rule of its own, and the first one offered for RevenueCat.**
  One secret key belongs to a RevenueCat project, and a project usually holds
  several apps: the App Store and Google Play apps of one product, or apps of
  different products. Every webhook carries `app_id` (the dashboard app of the
  event), and API v2 lists the project's apps (`/projects/{id}/apps`, covered
  by Read only on Project configuration). A product ticks its apps and takes
  every purchase of them, so a new plan or product in the app counts without
  touching the rule; "Only these products" would miss it.
- **The webhook goes on all apps.** One webhook for the project, split by
  Octadash, instead of one per app.
- **Order:** metadata, products, apps, customers, all. A product rule is
  narrower than an app, so a promotion product can go to another product.
- The app is read from the kept webhooks, so choosing By app on an account
  that already has webhooks applies to all of them when it is read again.
- MCP: `money_account_choices` lists the products and apps a rule can take;
  `use_money_connection` takes `apps`.

## App Store Connect: the store funnel of iOS apps (2026-11-30)

- **An account of the organization, apps by product.** Like money and cost
  accounts: one App Store Connect key serves the team's apps, and each app
  picks its product on the account page. Apps with no product are not read.
- **The key is a Team key with the Admin role.** Only Admin can POST
  `/v1/analyticsReportRequests`; the other roles can only read reports. Issuer
  ID, Key ID and the `.p8` are encrypted like every other secret, checked with
  `GET /v1/apps` before saving, and only pasted in the panel (the MCP gives the
  link: `panel_page app_store_keys`).
- **Requests: one ONGOING and one ONE_TIME_SNAPSHOT per app**, asked as soon as
  the app gets a product (so a key without Admin says so right away) and again
  by the worker if that failed. Existing requests are reused; an ONGOING that
  Apple stopped for inactivity is replaced.
- **Only DAILY instances of three categories** (APP_STORE_ENGAGEMENT,
  APP_STORE_COMMERCE, APP_USAGE). Weekly and monthly add nothing a sum of days
  does not. Standard and Detailed reports are both kept; the page prefers
  Standard.
- **Every row is kept** in ClickHouse `store_rows` with its report, instance
  and processing date, dimensions in a map and numbers in another, so a column
  Apple adds is kept without a migration. Reading a file again replaces its
  rows (key includes instance and row number).
- **Newer delivery wins by day.** Apple can deliver a day again with a later
  processing date, which replaces the whole day for that report. Nothing is
  merged across instances: queries take, per app, report and date, the rows of
  the newest instance (argMax by processing date).
- **Every three hours, at most 400 files per app per run**, oldest first, so a
  long history arrives over a few runs and never holds the queue.
- **Where it shows:** an App Store tab in the product's Traffic, next to the
  site. MCP: `app_store` (read) and `set_store_app_product` (write).
- **Sales are a second step:** Sales and Trends need the vendor number, and
  proceeds belong in Money; this step reads Analytics Reports only.

## Updates without downtime on Coolify (2026-12-01)

- **The cause is Coolify, not Octadash.** A Docker Compose resource on Coolify
  (4.7.10) stops and removes every container of the resource before
  `docker compose up` (`stop_running_container(force: true)` in its deployment
  job), Postgres and ClickHouse included, and no setting turns that off. On the
  maintainer's install the ingest was off for about 22 seconds and the panel
  for about 32, plus the time to boot, on every deploy.
- **Split, not resend.** Coolify updates a single-container application one
  container at a time (new one, health check, traffic moved, old one stopped).
  So the data runs in its own compose resource
  (`docker-compose.coolify-data.yml`, deployed only when a data image changes)
  and the panel, the ingest and the worker run as three Docker Image
  applications. Resending from the Octadash script and SDKs would not cover the
  Sentry, PostHog and OpenTelemetry SDKs, nor webhooks; it stays in the backlog
  for other hosts.
- **Same volumes.** The existing resource only changes its compose file: a
  volume's name comes from the resource and the volume key, not from the
  service, so the data stays where it is.
- **Names on Coolify's network.** The data services are named
  `octadash-postgres`, `octadash-clickhouse`, `octadash-valkey` and
  `octadash-garage`, because "Connect to Predefined Network" puts them on the
  network every other application of the server shares, and a plain `postgres`
  would answer for another product's database name too.
- **`OCTADASH_ROLE`.** A Docker Image application cannot set the command, so
  the image takes its role from this variable when it is set.
- **`octadash-health`.** Coolify 4.7 refuses quotes, parentheses and shell
  operators in a CMD health check, and the image has neither curl nor wget, so
  the image ships a small health script that checks the role it runs.

## A model call counted once on two paths (2026-12-01)

- **Checked first:** in the maintainer's install every AI call of the last 30
  days (125) came from the apps' own `$ai_generation` events; none from
  OpenRouter Broadcast, so nothing was counted twice. The bill of a connected
  AI account never adds to the calls (it replaces them on the days it covers).
  The risk was a product turning Broadcast on while its app already reports.
- **The generation id is the key.** OpenRouter Broadcast sends it as
  `gen_ai.response.id` (its docs: "the OpenRouter generation ID"), the same
  `gen-...` the app gets as the response `id`. The app sends it as
  `$ai_response_id` (or `$ai_generation_id`) on PostHog events, or
  `gen_ai.response.id` on spans. Stored in `ai_calls.generation_id`
  (ClickHouse migration 0021).
- **Merged when read, not when written.** Both rows are kept (nothing received
  is thrown away). Queries take one row per product and id: tokens and cost of
  the row with a sent cost, OpenRouter's first (what it billed, fees
  included), and the customer of whichever row named one. Rows without an id
  count each, as before.
- **Tell when it cannot be matched.** A product that receives calls both ways
  with some missing the id gets a warning in Costs and `twoPaths` in the MCP
  `ai_usage` tool. The setup skill now sends the id.

## Google Play: the store listing funnel and vitals of Android apps (2026-12-01)

- **Same shape as App Store Connect.** One account of the organization serves
  every product, and each Android app picks its product on the account page
  (`store_app`, `store_import`, `store_rows`). Apps with no product are not
  read.
- **A read-only service account, never a person's sign-in.** The JSON key, the
  bucket URI and optional package names are encrypted like every other secret
  and only given in the panel (the MCP gives the link: `panel_page
  google_play_keys`). The token is an RS256 JWT exchanged at Google's fixed
  token address; `token_uri` in the file is ignored, so a crafted key cannot
  send the assertion elsewhere. Play Console permission: "View app information
  and download bulk reports", at account level.
- **Saved even when the bucket refuses.** A Play Console permission can take a
  day to reach the bucket, so the account is kept as failing with what to
  check; only a key that does not sign in is refused.
- **Two sources.** The bucket's monthly CSVs (store performance by country and
  source, installs, crashes, ratings by breakdown, reviews), read as UTF-16 or
  UTF-8, and the Play Developer Reporting API (crash and ANR rate sets, overall
  and by version code, and the top error issues), read once a day for the
  last 30 days. An API that is off is a notice on the account
  (`connection.notice`), not a failure: the bucket is still read.
- **Each month is read again, each day kept once.** Google rewrites a month's
  files every day, 3 to 7 days late. Every file version is a new instance (its
  Cloud Storage generation), and the newest delivery of each day wins, as
  with Apple. A hash per app, report and day (`store_day`) keeps only the days
  whose rows changed, so a day is not stored thirty times.
- **Every column is kept.** Dimensions and numbers go to maps as the CSV names
  them; queries match names without case and accept the names Google used
  over time (Active Device Installs, Installs on active devices).
- **Rates are weighted by users.** Vitals rates of a period are the
  user-weighted mean of the days, shown as a percent next to Google's bad
  behavior thresholds (1.09% crashes, 0.47% ANRs).
- **Every three hours, at most 300 files per app per run**, newest month first.
- **Where it shows:** a Google Play tab in the product's Traffic, next to the
  site and the App Store. MCP: `google_play` (read) and
  `set_play_app_product` (write).
- **Next:** one "Stores" view that adds the App Store and Google Play of a
  product; sales and earnings (the bucket's `earnings/` and `sales/`, with
  "View financial data") in Money.

## Security, step 1: passive checks and domain expiry (2026-12-01)

- **Its own menu item, after Uptime.** Like Result, it is not an area a product
  turns on: it reads the site and API monitors, so it shows wherever Uptime
  does.
- **One request a day per site and API.** The design wanted the headers of the
  uptime check itself, but the check keeps a response's headers only when it
  fails. One GET a day, through the same address check as the monitors, is
  cheaper than storing headers on every check.
- **A check that could not run never resolves a finding.** Each check says
  what it could judge; a site that is down or a DNS timeout leaves the
  findings as they were. A resolver that answers no TXT record at all (some
  networks do) skips SPF and DMARC instead of reporting them missing on every
  domain.
- **Registered domain by the public suffix list** (`tldts`, pure JavaScript).
  An address on a platform's shared domain (`x.vercel.app`) has only its
  headers checked: its DNS and registration are the platform's.
- **Domain expiry through RDAP**, the registries' public lookup, found from
  the IANA list once per run. A finding at 30 days (critical at 7); the
  `domain_expiring` emergency at 14 days, not the 30 the old preview said:
  automatic renewals often run inside the last 30 days, and an emergency that
  fires on every healthy domain is noise.
- **Spread over the day.** Every 10 minutes the worker checks up to 10
  products whose last run is 23 hours old or that were never checked, so a new
  product is checked within minutes and a hundred products spread out.
- **Accepted stays accepted.** No run reopens it; undo puts it back to open.
- **Not yet:** notifications for new findings other than domain expiry, the
  Security card on the product page, TLS, subdomains and the active checks.

## MRR movements and voluntary or involuntary churn (2026-12-01)

- **Per customer, not per subscription.** A plan swap that ends one
  subscription and starts another (how Asaas changes a plan) is an expansion
  or a contraction, not churn plus new. ChartMogul and Baremetrics count the
  same way.
- **A price history, from now on.** `subscriptions` keeps only the latest
  state, so a plan change used to move the whole MRR history. The new
  `subscription_versions` table (ClickHouse 0022) keeps each price from when
  Octadash saw it. Existing subscriptions get one version from their start, at
  the price they have today: their past changes are not known, and the docs
  say so. MRR at any moment (the chart, the tiles) now uses the price of that
  moment.
- **The gateway's reason first, then the charges.** Stripe's
  `cancellation_details.reason` and RevenueCat's `expiration_reason` say why a
  subscription ended. Paddle and Asaas do not, so a subscription that ended
  within 30 days of a failed charge of its own, with none paid after it, is
  involuntary; the rest is voluntary. Kept as `end_reason` on the
  subscription.
- **One period at a time on screen.** The query takes several periods at once,
  so a monthly chart of movements needs no new query; it waits for a need.

## The period lists (2026-12-02, decided by the owner)

- **Every page offers Today, 24h, 7d, 30d and Custom**, with two exceptions
  only: Costs (Today, 7d, 30d, This month), because a budget is monthly and
  costs come by the day; and the store pages, App Store and Google Play (7d,
  30d, This month), because Apple sends its days 1 to 2 days late and Google 3
  to 7, so Today and 24 hours would always be empty.
- **A page can no longer pass its own list.** The picker takes the name of one
  of the lists in `PERIOD_LISTS` (`apps/web/src/lib/period.ts`). The store
  pages had made up their own list without asking; a new list is a decision
  for the owner, written here.

## Ready for bigger operations, and person profiles (2026-12-02, decided by the owner)

- **The order after 1.0** is four blocks: ready for production, teams and
  incidents, product analytics, then the cloud
  ([product](product.md#after-10-ready-for-bigger-operations)). A study of
  PostHog, Sentry, Better Stack and Datadog found that the areas are there;
  what keeps a team from adopting Octadash is trust in production (no
  two-factor sign-in, no load test, uptime from one place, no export), working
  as a team (no access per product, no on-call) and depth in product analytics.
- **Person profiles per product, off by default.** Without them there is no
  "what happened to customer X" and no cohort by property, so a product team
  keeps PostHog. With the switch on, the fields dropped today (e-mail, phone,
  CPF, CNPJ, password, address) stay dropped, and deleting a person by id
  comes in block A, before profiles ship.

## Two-step sign-in and sign-in with Google or GitHub (2026-12-02)

- **An authenticator app and backup codes**, through Better Auth's two-factor
  plugin (table `auth_two_factor`, column `twoFactorEnabled` on `auth_user`).
  Each person turns it on in Settings › Profile; it is on only after a code
  from the app confirms it. No codes by email or SMS: they depend on a channel
  being set up and are weaker. Passkeys come next, as their own step.
- **Google and GitHub come from the environment**, not from the panel: they
  belong to the install, the auth instance is built at start, and a client
  secret in the panel would need a restart anyway. Half a pair is ignored.
- **They don't change who gets in.** The same rule as email sign-up decides
  who may create an account (the owner, invited emails, or open sign-up).
  Google and GitHub confirm the address, so they reach an existing account
  with the same email.
- **The second step of Octadash applies to the password.** Signing in with
  Google or GitHub uses the second step set up there, as in other tools.
- **Not yet:** an owner requiring two-step sign-in from every member, and a
  reset in the panel for someone who lost the phone and the codes (the docs
  say how to do it in the database). Both come with block B (teams).

## Passkeys (2026-12-02)

- **Better Auth's passkey plugin** (`@better-auth/passkey`, table
  `auth_passkey`). The browser part uses `@simplewebauthn/browser` directly
  against `/api/auth/passkey/*`, so the panel needs no Better Auth client.
- **The device's lock is required** (`userVerification: required`) and the
  passkey is discoverable (`residentKey: required`). So signing in needs no
  email first, and a passkey proves the device and the person: it skips the
  two-step code, as in GitHub and Google.
- **Tied to the host of `OCTADASH_URL`.** Moving the install to another
  address leaves old passkeys behind; the password still works. Browsers only
  allow passkeys on https or localhost, so on plain http the options hide.
- **Adding one needs a recent sign-in** (Better Auth's fresh session), so a
  session left open on someone else's computer can't add a key.
- **Names are free text** with the device as a first guess; the list also
  shows the password manager when the browser reports it.
- **Anyone can add one,** with or without a password: someone who signs in
  with Google or GitHub adds passkeys in Profile too.
- **Not yet:** signing in from the email field's suggestions (conditional UI).
  Done on 2026-12-16: the email field's autocomplete is `username webauthn`
  and the sign-in page starts a conditional request where the browser
  supports it (`browserSupportsWebAuthnAutofill`). Pressing the button aborts
  it (one WebAuthn request at a time) and it starts again after; a failure
  shows the same message as the button. Setup and the SSO page keep plain
  `email`: there is no passkey to offer there.

## Load test and sizing (2026-12-03)

- **`scripts/load-test.mjs`, Node only.** It sends product events (PostHog
  batch), errors (Sentry store) and logs (OpenTelemetry JSON) at a fixed rate
  (open model: requests leave on schedule whether or not earlier ones
  answered) and, with ClickHouse and the product id, waits until the worker
  stored everything. The result is end to end, not only what the ingest took.
- **The first run found a real bug.** The worker stored about 100 items per
  second with idle CPU. Every stream's consumer shared one Valkey connection,
  and Valkey answers a connection's commands in order, so a read waiting on an
  empty stream (BLOCK 2 s) held all the others. Each consumer now reads on a
  connection of its own (`redis.duplicate()`), with a test that fails on a
  shared one.
- **Measured on 2 CPUs and about 4 GB:** 4,000 items per second accepted with
  p95 106 ms and everything stored about a second after sending stopped; the
  ceiling is about 6,000 per second, where the ingest's latency grows (p95
  near 1 s) but nothing is refused or lost. ClickHouse used up to 1.1 GB, the
  rest under 260 MB each. Published in the docs as Sizing.
- **The README no longer says "not ready for production".** It says what is
  measured and that backup and restore in one command comes next.
- **Caveat:** synthetic data, one product, one machine running the load too.
  Real payloads are larger; the page says to plan disk several times higher.

## Backup and restore (2026-12-03)

- **Commands in the image, not a script beside the compose.** `octadash
  backup`, `octadash backups` and `octadash restore latest|<id>` run from any
  container of the image: `docker compose run --rm worker backup` on Compose,
  the worker's terminal or Scheduled Tasks on Coolify. They come before
  `OCTADASH_ROLE` in the entrypoint, so on Coolify they never start a second
  worker. The image now carries `postgresql-client-18` (from the PostgreSQL
  apt repository; Debian's is older than the bundled Postgres).
- **Destination is always an S3 bucket.** `OCTADASH_BACKUP_*`, each falling
  back to `STORAGE_*`, so by default backups go to the file storage under
  `backups/`. That covers a bad upgrade, not a lost server; the docs say to
  point them at another machine. A local folder was left out: ClickHouse
  writes its part itself and cannot reach a folder in another container.
- **Postgres:** `pg_dump --format=custom`, uploaded in 64 MB parts above that
  size. Restore turns it into SQL first (a broken dump stops there), then
  drops every schema the install made (public and pgboss) and loads it in one
  psql transaction: a failure leaves Postgres as it was.
- **ClickHouse:** native `BACKUP DATABASE ... TO S3(...)`, run `ASYNC` and
  polled, so size does not hit the HTTP timeout. Restore goes to
  `<db>_restoring` and then replaces the database, so a failed restore keeps
  the old one. The bundled Garage answers to region `garage` and ClickHouse
  signs for us-east-1, so `octadash.xml` names the region for the `garage`
  and `octadash-garage` endpoints. Full backups only for now; ClickHouse's
  `base_backup` (incremental) is the next step when databases grow large.
- **Files:** in place when the backup bucket is the file storage; otherwise a
  mirror in `<prefix>files/`, synced at each backup by walking both sorted
  listings together (copies only new files, removes what retention removed),
  so a large storage is never copied in full nor held in memory.
- **A backup is complete when its manifest is written, last.** The manifest
  holds the version and both migration lists; restore refuses a backup with
  migrations this version does not know, and runs the newer ones after.
  `OCTADASH_BACKUP_KEEP` (7) complete backups are kept; a run that died is
  deleted once a newer one completes.
- **Restore refuses while web, ingest or worker are connected** (by their
  Postgres application names); `--force` for Coolify, where the command runs
  inside the worker.
- **Tested in CI end to end** (`scripts/test-backup.sh`, job "Backup and
  restore", which the manifest waits for): install with `docker-compose.yml`,
  data in Postgres, ClickHouse and the files, back up to a second S3 store,
  delete every volume, start empty, check restore refuses while running,
  restore, compare. Its first run caught that the job queue's `pgboss`
  schema was left out of the restore.
- **Not yet:** a schedule inside Octadash (cron or Coolify's Scheduled Tasks
  for now, with a heartbeat monitor to know it stopped), incremental
  ClickHouse backups, and a backup status in the panel.

## Deleting a person's data (2026-12-03)

Fourth item of block A (LGPD art. 18, GDPR art. 17). Octadash keeps no person
profiles, so a person is found by the id the app sends for them, typed by an
owner or admin (or given to the `delete_person` MCP tool).

- **Found by the id and its hash.** The ingest stores `distinct_id` and person
  ids inside kept payloads as `personId(product, id)` (moved to
  `@octadash/core` so both sides compute it the same); errors keep the id, or
  `h:` and the hash when it looked like an e-mail. Both are looked for.
- **Logs, traces and metrics: only attributes that name a person**
  (`enduser.id`, `user.id`, `user_id`, `customer`, `account.id`, `person`,
  `distinct_id`), matching the id or the hash exactly. Free text (a log body)
  is not searched: a short id like `42` would delete other people's lines.
- **Costs lose the id, not the row.** `usage_costs` and `ai_calls` get
  `customer = ''`: the money was spent and totals must not change.
- **Kept on purpose:** payments and subscriptions (the gateway's records,
  under tax and accounting duties: delete the customer there too), items over
  1 MB kept as files (not opened; they expire with retention), backups (until
  replaced).
- **ClickHouse mutations, not lightweight deletes,** like the retention trims:
  counted first (the counts go in the record), then `ALTER TABLE ... DELETE`,
  run in the background. The panel answers at once with what was found.
- **A record in Postgres (`person_deletion`):** when, who asked (the panel
  user, or "name (AI app)"), rows found per table, and the person only as the
  hash, never the typed id. Shown in Product settings as the proof the law
  asks for; it goes with the product.
- **Not yet:** the data processing agreement and consent in the script (the
  rest of this block A line), and a public API endpoint, which comes with the
  public REST API.

## Money problems, chargebacks and trials (2026-12-16)

- **A chargeback open or lost counts as money given back.** Stripe takes the
  disputed amount from the balance when the dispute opens, and Asaas already
  mapped chargebacks to refunded; before this, a Stripe charge under dispute
  still counted as revenue. A dispute won gives it back. A Stripe key without
  Read on Disputes counts every disputed charge as open: the safe side for
  revenue, and the page says how to tell them apart.
- **`payments.dispute` is a column, not a status.** A new status would break
  every `status IN ('paid', 'refunded')` sum; the status stays what the money
  did and `dispute` says why.
- **Open charges ignore the period**, up to a year old: an overdue boleto is
  money to chase today, whatever range is shown. Older ones are abandoned.
- **Refunds and chargebacks by the charge's date**, since not every gateway
  says when the money went back.
- **A trial converts with a paid charge on its subscription from a day before
  the trial ended**: the status alone lies (a past_due subscription is not
  canceled yet), and app stores charge up to a day early. `trial_end` is kept
  like the start date: a read that does not say it leaves the one seen.
- **Reconciliation is "paid, not seen in the product"**: the product does not
  tell Octadash who has access, so a first charge whose customer the product
  never named with `$customer` afterwards (a day of grace) is the signal.
  Renewals are left out (an inactive customer renewing is not a lockout), and
  so are products that never send `$customer`, which get a card saying how.

## Revenue by plan, country and channel; cancellation reasons (2026-12-16)

- **"Channel" is where it was sold**, the store for apps sold through
  RevenueCat (App Store, Google Play...) and the gateway otherwise. The
  acquisition channel (search, social, ads) needs each paying customer tied to
  the visit that brought them, which Octadash does not keep yet; it comes when
  the person profile carries the first source.
- **Plan is the gateway's product id**, named at view time from the gateway's
  product list (kept 10 minutes per account), so a rename in the gateway shows
  without a re-read. Asaas has no catalog: the subscription's description is
  the plan. A renewal without products of its own takes its subscription's.
- **Country belongs to the customer**: a payment that does not say takes the
  last country known for the same customer, and a later read without a country
  (Paddle webhooks carry only the address id) keeps the one already stored.
  Asaas counts as Brazil: it charges in reais, for Brazilian accounts.
- **Cancellation reasons are codes, not comments.** Stripe's free-text comment
  can carry personal data and would need the log masking in the panel's path;
  the codes (Stripe feedback, RevenueCat expiration reason) answer "why" by
  themselves. Payment failures count together whether the gateway said it or
  Octadash inferred it as in MRR churn. Trials that never paid are left out:
  they are in Trial conversion.
- **Its own card, loaded apart** (Suspense) and its own MCP tool
  (`money_breakdown`), so the rest of Money is not slower and `money` keeps its
  size.

## Break-even, burn and runway (2026-12-16)

- **On Result, from closed months.** The average of the last closed months
  (up to 3) before the month shown: the open month would make every month look
  like a loss until it ends, and three months smooth one odd bill.
- **Break-even is revenue, not MRR**: costs over the share of revenue left after
  gateway fees and tax, so it holds for one-off sales and subscriptions alike.
- **Cash is typed in.** Octadash reads no bank, and gateway balances are only
  part of it; a `cash_balance` row per balance typed (panel or MCP
  `set_cash_balance`), the newest day counts, history kept. Only owners and
  admins who see every product type it or see runway: cash is the
  organization's, not a product's.
- **Runway counts from the day of the balance** at the burn of the closed
  months; without burn it does not run out.

## Diagnoses crossing Money: paid and not seen, buying pages, unprofitable customers (2026-12-16)

- **Paid and not seen** is the "payment approved + account not activated"
  diagnosis. "Activated" is read as "the product named the customer after
  paying" (any event, AI call or cost with `$customer`), the same reading as
  the Money card: the activation event is per person (distinct_id) and the
  payment is per gateway customer, and most products do not tie the two on
  the activation event. It only fires in a product whose 4 weeks before show
  it usually names its new customers (at least 3, under half the mark
  unseen); a product that sends `$customer` on some events only would
  otherwise be a false alarm every week. Every 6 hours: it scans 5 weeks of
  events with `$customer`.
- **Errors on the buying pages** is "errors + abandoned checkout". Octadash has
  no checkout concept, so the buying path is read from the page address (a
  list of English and Portuguese words as a path segment), and "abandoned" is
  read as paid charges of the last 6 hours under half of the same hours over
  the 4 weeks before. Both must hold: errors alone are the error rules' job,
  fewer sales alone are normal noise. Products that sell under 3 in those
  hours are left out. Every 15 minutes; sales are read only for products with
  errors on those pages.
- **Customers who cost more than they pay** counts costs as Costs does (list
  price, units without an amount at the price set) and what they pay a month
  as their subscriptions now (so an annual plan paid 11 months ago still
  counts), else what they paid in 30 days. Free users are out: costing money
  without paying is a pricing question, not this signal. One signal per
  product naming the 5 worst. Once a day.
- **"Subscription canceled + access kept" stays out** (decided earlier): a
  product with a free plan keeps access on purpose.
- Rule numbers have their own names (`unseenCustomers`, `checkoutPeople`,
  `costShare`...) because the panel labels a number by its name across rules.

## Credits used and left (2026-12-16)

- **The app reports credits on its own events**: `$credits_used`,
  `$credits_added`, `$credits_left`, numbers, on any event. No setting per
  product: the names say what they are, the same way `$cost` and `$customer`
  do. A gateway knows a pack was bought, not how many credits it gave or how
  many are spent, so payments alone cannot answer it.
- **The app's balance is the truth.** Left is the last `$credits_left` each
  holder sent (within a year), not added minus used: events leave the
  retention, a refund or a manual grant would drift a sum, and the app already
  knows the number.
- **A holder is the `$customer`, else the person**, as costs per customer.
- **Cheap to skip**: the query looks for the text `"$credits_` before parsing
  any JSON, and the card stays hidden while no product sends credits.

## Dependency upgrade (2026-12-16)

- Everything moves to its latest stable release, changelogs read first: Next
  16.5, Better Auth 1.7.30, ClickHouse client 1.26, Biome 2.6.11, pg-boss 12.42,
  croner 11 (heartbeat schedules; its DST change follows Vixie cron),
  SimpleWebAuthn browser 14 (only drops old Node), Fumadocs 17 with MDX 16
  (Base UI is now `fumadocs-ui` itself; page content is loaded with
  `page.data.load()`; the language switch shows on its own), Hono 5 in the
  ingest (no wildcard or optional routes, so the router change does not touch
  it; tests pass) and DayPicker 10 as `@daypicker/react` (`table` class key is
  `month_grid`).
- **TypeScript stays on 6.x**: 7 is out, and the architecture rule holds it
  until Next.js and the editor tooling fully support it.
- **@types/node stays on 24**: it matches the runtime in the image.
- **Biome `useMathMinMax` is off**: it flags `a < b ? a : b` on ISO date
  strings (`'2026-12-01' < today`), where `Math.min` returns NaN. Turning it
  on would have broken period and money code silently.
- `noUndeclaredEnvVars` is off for `scripts/` and `docker/`: they run outside
  Turborepo tasks, so there is no task to declare their variables in.

## Access per product and the viewer role (2026-12-16)

First item of block B. A member can be limited to some products and groups,
and a fourth role, viewer, only reads.

- **Who is limited.** Only members and viewers. Owners and admins always see
  every product: they manage channels, rules and accounts that cover every
  product, and a limited admin would see half of a setting.
- **The limit is products and groups, kept as arrays** (`member_access`, one row
  per limited person). No row means every product, so existing members keep
  what they had. Arrays instead of one row per product, so deleting a product
  or a group can never empty the list and turn a limited person into one who
  sees everything: a missing id just matches nothing. A group counts with the
  products it has at the time.
- **Invitations carry the limit** (`invitation_access`). It is copied to
  `member_access` before the person joins, so there is no moment in which they
  see every product.
- **One choke point in the panel.** `requireOrg()` returns `access` (the ids
  the person sees, or `null`). Pages and actions read products and groups
  through `@/server/visible`, the same calls as `@octadash/db` filtered by it:
  a product outside it is a 404, "All products" pages pass the list instead
  of `null`, and a group keeps only the products the person sees. The emergency
  strip, TV mode on a signed-in screen, the live-update routes and the data
  export apply it too.
- **The organization's own settings** (general, groups, integrations, API
  tokens, usage and limits, channels, alert rules) are hidden from a limited
  person and redirect to their profile: each covers every product.
- **The MCP and the REST API are untouched**, because only owners and admins
  can create tokens or approve AI apps, and a token stops working when its
  maker is no longer one. The `organization` tool says what each member sees.
- **The viewer only reads.** Better Auth gets the role through its access
  control (same organization permissions as a member). The panel checks it:
  `requireOperator()` refuses taking or closing emergencies, notes, error
  actions, funnels and saved log searches, and the buttons are not shown
  (`CanActProvider`).
- **Not yet:** a limit per area (a viewer who sees only Money), per-person
  notifications (block B, later item) and SSO groups mapped to products.

## Continuous export (2026-12-16)

The "next" of block A's API and export item. Owners and admins send the raw
rows, as Octadash writes them, to a webhook or an S3-compatible bucket.

- **Follows when Octadash wrote the row, not its timestamp.** Every exported
  table gets `inserted_at`, stamped by the insert functions. A position on
  `timestamp` would skip a row that arrives late with an old time (an offline
  phone, a backfill), and `received_at` is set by the ingest before the queue,
  so a busy queue could still hide rows. Rows wait two minutes before they go,
  so an insert that is still landing is never passed over.
- **Default 1970, set by the insert, never `now64()`.** ClickHouse computes the
  default of an old part on every read, so `DEFAULT now64()` would make every
  old row look new on each run. Old rows read as 1970: a destination starts
  when it is made and the one-off export covers the past. A minmax index on
  the column keeps each run from reading old parts.
- **A batch never splits an insert.** One insert shares one `inserted_at`, so
  a position is always an insert's time; a big insert goes as several bodies.
  The position moves only after delivery: at least once, never zero. Each
  body has a batch id (and each file a name) that repeats when resent, so the
  receiver can drop duplicates.
- **Webhook: 5,000 rows a POST, signed like alert webhooks, no gzip** (most
  receivers handle plain bodies). **S3: up to 100,000 rows a gzipped file**
  under folder/kind/day. Every 5 minutes, hour or day per destination; one
  job every 5 minutes, four destinations at once, four minutes per
  destination per run.
- **Payments are versions.** `payments` is a ReplacingMergeTree that a sync
  rewrites, so a payment goes again each time it is written; the receiver
  keeps the latest `updated_at` per `connection_id` and `id`.
- **Addresses and keys only in the panel.** The MCP tools list, change what is
  sent, test, pause and delete, but cannot add a destination or change its
  address or keys: a leaked token must not be able to send the data to a new
  place. Same rule as alert channels. Owners and admins only.
- **Private addresses refused** unless `OCTADASH_UPTIME_ALLOW_PRIVATE=true`, the
  install's existing switch for reaching its own network.
- **Not yet:** BigQuery, Snowflake and ClickHouse Cloud as native destinations
  (an S3 bucket loads into all of them). A failing export and backfilling from
  a past date came next (below).

### Failing export and backfill (2026-12-16)

- **A failing destination is a signal, `export_failing`**, one per
  destination (key `export:<id>:failing`), opened after the run that failed
  and told after 30 minutes (`minutes`), so one bad run of a 5-minute
  destination says nothing. Incidents belong to a product, so it shows on the
  destination's first chosen product, or the organization's first when it
  sends every product (as "Products stopped together" does). Ends at the next
  delivery; pausing or deleting the destination closes it without a message.
  A signal by default: nothing in the products is down, and no row is lost.
- **Backfill follows the rows' own time, capped by when the destination began
  sending each kind.** The rows a destination never sent are exactly those
  written (`inserted_at`) up to when it began sending that kind; so a backfill
  sends `inserted_at <= start` and `time >= from`, and nothing goes twice. The
  start of each kind is kept in `kind_starts` (migration 0090); destinations
  made before read their kinds as started when they were made. Ordering by
  `inserted_at` would not work: every row older than migration 0024 reads 1970.
- **In steps, at every 5-minute run, after the regular sending**, within the
  same four-minute budget per destination; the next run goes on from the last
  time sent. Each step reads the next row's time, then groups one day from
  there, so a long history is never grouped at once. A step never splits rows
  of the same time. It waits while the regular sending fails (same address).
- **Kept apart at the receiver**: files under `backfill/` in a bucket, the
  header `X-Octadash-Backfill: true` on a webhook, and batch ids that never
  match the regular export's.
- **The day is UTC**, from its start, in the panel and `update_export`
  (`backfillFrom`); asking again replaces the backfill, `stopBackfill` ends it.

## Security step 2: TLS and one rule per severity (2026-12-16)

- **TLS is read with handshakes a browser could make**, never a scanner's: the
  normal one, one per old version (TLS 1.0, 1.1), one with only anonymous
  ciphers and, when the server has no TLS 1.3, one with only forward-secret
  ciphers. What the worker's own OpenSSL cannot offer (3DES, RC4 and NULL are
  not built into Node's) is not judged, so nothing is reported on a guess.
- **Severities:** TLS 1.0/1.1 accepted is medium (retired by RFC 8996, fails
  PCI DSS, but no attack on a current browser); anonymous ciphers, a key under
  2048 bits (RSA) or 224 bits (EC), a self-signed certificate and an incomplete
  chain are high. Accepting ciphers without forward secrecy _alongside_ good
  ones is not a finding: Cloudflare's default does it and the owner cannot
  change it on the free plan; only a server with no forward secrecy at all is
  (medium). Expired and wrong-name certificates stay with Uptime, which already
  fails on them. Revocation (OCSP) is next.
- **One rule per severity, as the product doc says**, seeded critical =
  emergency, high and medium = signal, low = off. One incident per product and
  severity, not per finding: twenty products with a hundred findings stay
  readable. It opens only on new or returning findings (what was already listed
  never alerts after the deploy), later findings of that severity join it, and
  it ends when every one it names was fixed or accepted (accepting ends it at
  once, without waiting for the next run). Domain expiry keeps its own rule.

## Deploy marks and "more errors after a deploy" (2026-12-16)

Part of block B (teams and incidents). Every production deploy becomes a mark
on the Errors, Traffic and Usage charts, on the Overview and product page
timelines and on the emergency page.

- **One reading for every source.** GitHub, Vercel, the API and sentry-cli go
  to a new `deploy` table; Coolify's stay in `infra_event` and are read with
  them (`listDeploys` merges both). A restart that built nothing is not a
  deploy.
- **GitHub and Vercel by signed webhook, per organization.** A `connection`
  like the other integrations, with its own address
  (`/hooks/deploys/<platform>/<token>`). GitHub: Octadash makes the secret and
  shows it only on the connection's page, to owners and admins (the MCP
  answers with that page, never the secret). Vercel shows its own secret
  once, so the person pastes it; until then its webhooks are refused (401).
  GitHub reads deployment statuses and published releases, which also covers
  Vercel Hobby, Netlify and Render through their GitHub integration. Vercel's
  account webhooks need Pro or Enterprise.
- **Product per repository or project, never guessed.** Like Coolify
  resources: each target shows up with its first webhook and a person picks
  its product. Deploys are kept from the start without a product and move
  with it when one is picked.
- **Events that are not deploys are answered 202 and not kept.** The setup
  asks only for deploy events; a push someone ticked too says nothing about
  deploys, and keeping every push of every repository would fill the table.
  Every deploy event keeps the whole body in `data`.
- **Production only on the charts.** Everything counts as production except
  preview, staging, dev, test, QA, sandbox, homolog, UAT, demo, beta and alpha,
  so a custom name ("prod-eu") still shows. Failed deploys show on the
  emergency page, not on charts.
- **Recording from a CI lives with Errors** (`record_deploy`, write on
  Errors), as sentry-cli's releases do; connecting lives with Settings.
- **"More errors after a deploy" is a signal, on by default.** The errors in
  the window after a production deploy (30 min) against the same window
  before: at least 10 and 3 times as many. Judged once per deploy when the
  window ends; of two deploys inside one window only the last is. The text
  says the deploy "may have brought" the errors, never "caused" (diagnosis
  rule). It closes on a later production deploy, when errors fall back, or
  after a day. Its numbers are called `before`, `errors` and `watch` because
  `minutes` already means "notify after" for every rule.
- **Error spike says the deploy too.** An error spike with a production
  deploy in the hour before names it, with the same "may be related".

## Security step 2: subdomains (2026-12-16)

- **Inventory per organization and domain, not per product**: two products on
  `example.com` share one read of crt.sh a day. Names found on a domain's
  first read are its baseline; only later ones are "new" (a medium finding
  until assigned or set aside), so adding a domain with 300 old names does not
  open 300 findings.
- **Tell, do not guess**: a name a monitor watches goes to that monitor's
  product; every other one stays "not assigned". A product sees the names
  assigned to it plus the unassigned ones under the domains its monitors use
  (`project_domain`, rewritten on each run). "Set aside" is for names that are
  not a product (mail, a provider's), and a monitor never takes one back.
- **Orphans are checked on every name, set aside included**: it is still your
  domain. Fingerprints follow can-i-take-over-xyz (checked 2026-12-16):
  "vulnerable" there is critical here, "edge case" (the provider sometimes asks
  for proof: GitHub Pages, Heroku, Vercel, Netlify, Shopify, Webflow, Tumblr)
  is high. A CNAME to a name that does not exist on no known provider is only a
  finding when the target's whole domain is gone (anyone can buy it); a missing
  name under a domain someone holds is not claimable.
- **At most 1000 names per domain**, newest certificates first, and 8 checks
  at a time; one verdict per name and run however many products share it.
  crt.sh is tried twice; when it fails the domain is read on the next run.

## Security step 2: proving a domain (2026-12-16)

- **TXT at `_octadash.<domain>` with `octadash-verify=<token>`**, on the
  registered domain (proving `example.com` covers its subdomains), like Google
  and GitHub do. One token per organization and domain, the same every time it
  is asked for, so instructions already followed stay valid.
- **Looked for every 10 minutes for two weeks while pending, once a day after.**
  A record taken away undoes a DNS proof; a failed lookup, or a resolver that
  answers no TXT at all, never does.
- **The owner may confirm instead only where sign-up is closed**
  (`OCTADASH_OPEN_SIGNUP` off): there every account is the owner's or invited,
  so the owner's word is enough, as the product doc says for self-hosted. On
  the cloud only DNS counts. The MCP confirm checks the token's user is owner.
- Nothing uses the proof yet: it is ready for the active checks.

## Status pages and maintenance windows (2026-12-16)

Block B item, built during the backlog sprint the maintainer asked for
(16 and 17 December).

- **One page per product or group, at `/status/<address>` of the panel.** The
  address is unique across the install, so a path never needs the
  organization. A group page is the "eight products, one update" case.
- **Pages start as drafts with every monitor.** Monitor names are often
  internal, so nothing is public until someone turns on Published; a draft
  opens only for members and is marked `noindex`. Only monitors of the page's
  current scope are shown, so moving a monitor to another product takes it off.
- **Incidents are written by people, never by an emergency.** The emergency
  page offers "Post to the status page" with the emergency and monitor filled
  in. An incident shows on its own page and on every page that shows a system
  it affects. Any member can write one; owners and admins delete.
- **Overall state** is the worst of the systems' checks and the open
  incidents (minor reads "degraded", major "partial outage", critical "major
  outage"). A day bar is red above 10% failed checks, amber below.
- **Maintenance windows suppress emergencies, not checks.** A whole product
  holds every emergency of the product (and monitors added later); a single
  monitor holds only its own down emergency. Signals and notices still open:
  they wake nobody. An emergency open before the window stays open. Up to 31
  days per window.
- **The end of a window is checked once.** The notify job marks each ended
  window (`ended_checked_at`) and opens the emergency of every covered
  monitor still down, with "Still down when the maintenance ended". Other
  rules open theirs on their next run.
- **Checks inside a window do not count** against the page's uptime or bars,
  so planned work does not read as an outage.
- **Own domain through the proxy, root only.** A request to `/` on a host that
  is not the panel's is rewritten to that domain's page (or sent to the panel
  without one). Only `/` is matched, so the panel, its API and internal calls
  never pass through it. DNS and the certificate are the owner's; the docs say
  how (Coolify: add the domain to the web application).
- **Public data cached 30 seconds per process.** A page with many visitors
  during an outage does one set of queries every 30 seconds.
- **Not yet:** email subscribers (needs the owner's email channel and
  unsubscribe links), recurring windows, and maintenance shown on the Uptime
  board.

## Audit log (2026-12-16)

Block B item "audit log". Owners and admins see who changed what, from the
panel, the MCP server and the REST API.

- **Postgres, not ClickHouse (`audit_event`).** A change is a person's act:
  a few hundred a day in a busy organization, read by filters and pages. It
  needs no rollup and must be there right after the change.
- **One vocabulary for panel and AI.** The action is the MCP tool's name
  (`create_monitor`, `set_alert_rule`); the panel's own changes get names in
  the same style (`change_role`, `invite_member`). Each action belongs to one
  item (monitor, channel, rule, member, key...) and has one verb, listed in
  `packages/db/src/audit-actions.ts`. The panel shows item and verb in two
  columns, so no sentence has to agree in gender in Portuguese. A test fails
  when an MCP tool that writes has no line there.
- **Every tool that writes is logged by the dispatcher** (`withAudit`), so a
  new tool cannot forget it; the panel calls `audit()` in each server action.
  A line that fails to write never undoes the change: it goes to the server
  log.
- **Secrets never stored.** `detail` keeps what was sent without keys named
  like secrets, tokens, passwords or keys, cut to 300 characters per value.
- **The person's name is copied** on each line, so the log still reads after
  they leave. AI and API lines name the person behind the token and keep the
  token's id.
- **Kept while the organization exists**, deleted with it. No retention
  setting yet: the volume is small. Exports (`/api/v1/export/audit`, CSV or
  NDJSON, the same filters) are themselves logged, as are the raw data
  exports.
- **Not logged:** sign-ins (Better Auth's sessions), personal view choices
  that change nothing for others (language, Overview cards in the panel), and
  what the worker does on its own (emergencies that open and close by
  themselves are in each emergency's history).

## On call and escalation (2026-12-16)

Fifth item of block B, built during the 16 Dec push. Decided by the pattern
already approved (Better Stack, PagerDuty, Grafana IRM), nothing left open.

- **Schedules and policies apart** (the PagerDuty shape): a schedule says who
  is on call; a policy says who is called for which products. One schedule
  can serve many policies, and a policy can call several schedules.
- **Policy per product, group or every product**, most specific wins. No
  policy keeps today's behavior, so a solo owner never sees any of it.
- **Starts when the first message goes out**, after the rule's wait, so a blip
  closed before anyone was told never calls anyone. Signals, notices and
  incidents grouped under a bigger one never escalate.
- **Taking it stops it.** Steps wait for "I'm on it" (or a button in a chat
  message, when those land), not for a reply to the email.
- **Ten at once, one message**: the step's calls are grouped per person and
  per channel in each pass, like alert deliveries.
- **People by email today**, at their account address through the
  organization's first email channel (the invitation path). The per-person
  routes of the "notifications chosen per person" item replace the inside of
  `reachPerson` without touching escalation. With no email channel, the page
  warns and the timeline shows the call as not sent.
- **Repeat up to 9 times, then stop** and say so on the timeline; the
  emergency stays open. No infinite paging.
- **Overrides up to 92 days**, newest wins; a member may put themselves in
  (a swap) but not others. Someone who left is skipped, and their overrides
  stop counting.
- **Calendar feed per person**, their own turns only, a week back to three
  months ahead, token shown once and stored as a hash.
- **Not yet:** phone and SMS calls. Layers and "I'm on it" from the email
  came the same day (below).

### Layers and "I'm on it" from the email (2026-12-16)

- **Layers are rotations over the schedule's own**, the PagerDuty shape: each
  has its people, turns, time zone and optional hours; the highest layer that
  covers the moment and has started wins, overrides above all. Kept inside the
  schedule (not separate schedules chained by policies) so "whoever is on call
  in Primary" stays one target and the calendar shows one answer.
- **Hours are days of the week plus a window in the layer's own zone**; a window
  ending at or before its start runs past midnight, and 00:00 to 00:00 is the
  whole day. Per-layer zones are what make follow the sun work (each region in
  its own office hours, daylight saving included).
- **The first layer can have hours too**, so "business hours only, nobody at
  night" is possible; outside every layer nobody is on call and a policy step
  that names the schedule skips it, like a schedule where everyone left. The
  page says why nobody is on call.
- **Stored on the schedule**: `hours` and `layers` (jsonb, at most 5 over the
  first). Old schedules are a single layer that covers every hour, unchanged.
  The rotation math stays pure in `packages/db/src/oncall.ts`; with layers, the
  shift's start and end come from walking the edges 29 days around.
- **"I'm on it" from the email is a signed link, not a reply**: replies need
  inbound mail per install. The link names the organization, the person and up
  to 20 emergencies, is signed with `OCTADASH_SECRET` and lasts a day; nothing
  is stored. Only e-mails written to one person carry it (escalation calls and
  personal notices), never a channel's list, since a list has no single person
  to act as.
- **Opening it does nothing**: mail scanners open links, so the page lists the
  emergencies and the button (a POST) takes them. The take is the panel's own,
  limited to products the person sees, audited "via e-mail".
- **Two-step sign-in wins over the mailbox**: where the organization requires
  it, the person signs in first with the same account; a different account or
  one without the second step is refused. Without the requirement, the link
  alone acts, as chat buttons do for a linked chat person.

## Stickiness, paths, North Star and chart notes (2026-12-16)

The medium Product usage items, built during the backlog sprint.

- **Stickiness is two ratios, not a chart**: DAU/MAU and WAU/MAU over the
  page's period, on Activation and inactive, counted by the hashed id like the
  rest of that page. Days with no one count as 0, so a quiet weekend lowers it
  as it should.
- **Paths start at each person's first time doing the event** in the period
  and take the next 3 different events (repeats in a row count once), or the 3
  before. One query with arrays per person; a page view carries its address so
  "/welcome" and "/pricing" are different steps. Kept to 20 paths: a full
  Sankey of every branch is noise at this size.
- **One North Star per product**, an event counted as people or as times, in
  weeks of 7 days up to now whatever period the page shows, so the number
  never changes meaning with the period picker.
- **Chart notes are their own table**, per product or for every product, shown
  on the Product usage and Traffic charts with deploys and emergencies, and in
  the table view for screen readers. Times are typed in the organization's
  zone, the one the charts use.

## Segments (2026-12-16)

Block C, item 4, built during the backlog sprint the maintainer asked for.

- **Named "segments" in the panel**, not "cohorts": "who comes back" already
  shows sign-up cohorts by week, and two meanings of one word would confuse.
- **A segment keeps its rule, not its people**: did an event at least N times
  in the last D days, did not do it, or a profile property is / contains / is
  set. Membership is computed in ClickHouse when a query runs, so a segment is
  never stale and there is no job that rebuilds lists for many products.
- **One condition for every Product usage query**: the segment is part of the
  usage scope, next to source and client, so the numbers, events, funnels,
  retention and per-client split all follow it without a query of their own.
  Event alerts carry the same condition.
- **Per product**: people are counted by the hashed `distinct_id`, which
  differs per product, so a segment of every product would mean nothing.
  An alert for every product has no segment.
- **Property rules need person profiles** and read the newest `$set` value
  (or the first `$set_once`), the same merge the person page shows.

## Activation and inactive people (2026-12-16)

Block C, item 3, built during the backlog sprint the maintainer asked for.

- **Counted by the hashed `distinct_id`**, so activation, adoption and
  inactive people work without person profiles; with profiles on, the page
  only adds names (up to 20 each) by looking the hashes up.
- **One activation event per product**, chosen like the sign-up event, with a
  fixed 7-day window. Sign-ups of the last 7 days are left out so every person
  counted had the full window. A per-product window can come later without a
  new table.
- **Inactive days are per product** (14 by default, 1 to 90): a daily app and
  a monthly one cannot share a number. "Went inactive" means the last event
  fell in the period shifted back by those days and no event came after;
  "came back" means a gap of at least those days before the first event in the
  period, looking 180 days back.
- **"People going inactive" is a signal** (`people_inactive`): once a day, the
  people who crossed the line in the last 7 days against the weekly average of
  the 4 weeks before, raised at 50% over with at least 10 people. Same shape
  as "Sign-ups dropped", so a product with many people going quiet at once is
  one incident per product, not one per person.

## Person profiles (2026-12-16)

Block C, item 1, built during the backlog sprint the maintainer asked for.

- **Profiles live in ClickHouse, append-only** (`person_updates`), not in
  Postgres: one row per person per ingest batch, and only when the person sent
  something new or an hour went by (the ingest remembers the last digest per
  person). A profile is merged when read: `$set` newest wins, `$set_once`
  first wins, a set value wins over a set-once one. This keeps the write path
  as cheap as events at any volume; reads are per person or a capped list.
- **Their own stream** (`people`), so the worker writes them apart from
  events, with the product's event retention; shortening that retention trims
  them too.
- **The id is kept as sent only when it does not look personal.** An e-mail or
  a document used as `distinct_id` stays a hash; search still finds it by the
  exact value, hashed the same way.
- **Turning profiles off deletes them**, after a confirmation, so "off" means
  what the product doc promises: nothing about a person but the hash of the id.
- **Payments in the timeline** are matched by the `$customer` values the
  person's events carry, and by the person's own id, hashed with each payment
  account of the product, the way cost per customer already does.
- PostHog `$set` events and `/engage/` keep going to `received` as they came;
  with profiles on they are also read into the profile.

## Notifications per person (2026-12-16)

Block B item "notification per person". Each person chooses what reaches
them and where, on top of the team's channels.

- Topics: emergency, signal, notice (new issue), daily summary, mention, page
  (on-call). Destinations: the account's e-mail, or the person's own channels.
- Defaults keep today's behavior: emergencies, signals, notices and the
  summary go to the team's channels only; mentions and on-call calls go by
  e-mail, because they name one person and nobody else would see them.
- Own channels are rows of `channel` with `user_id` set. Every team list
  (alert rules, summary, invitations, the Channels page, the MCP) leaves them
  out, so the team never sends to a person's private chat by accident.
- Personal e-mail goes through the organization's first e-mail channel (SMTP
  or Resend), to the account's address. No second mailer setting.
- The summary goes to people who chose it even when the team summary is off,
  at the organization's hour, with only their products.
- Each personal attempt is a `notification` row with `user_id`, so the
  emergency timeline and each channel's "last sent" work as for the team.
- The MCP reads and sets one's own choices; adding an own channel needs a
  secret, so the tool answers with the panel link.

## Comments and mentions (2026-12-16)

Block B item "comments with mentions".

- Error issues get `issue_comment`; emergencies keep their notes
  (`incident_event` kind `note`), which now carry `mentions`. One timeline per
  emergency, no second thread beside it.
- A mention is a member id, from the **Notify** picker or from "@word" in the
  text (first name, whole name without spaces, or the e-mail before the "@",
  accents ignored). The author never mentions themselves.
- Mentions go through the person's Notifications choices (topic `mention`, by
  e-mail by default), sent after the answer (`after()`), each attempt a
  `notification` row with `user_id` and event `mention`.
- A comment is deleted by its author or an owner or admin, kept hidden in the
  database so the audit log line still points somewhere.
## Incidents by hand, MTTA and MTTR (2026-12-16)

Last items of the incident tools in block B, same push.

- **A page of its own, "Incidents"**, right after Uptime in the menu, for
  every product, a group or one product, like Security. Not in Uptime: an
  incident can come from any area (payments, costs, errors).
- **Opening by hand needs one product**: every incident belongs to a product,
  so filters, groups and policies keep working. A problem across products is
  opened on the main one and the others named in the details.
- **Emergency or signal, chosen by the person.** An emergency is told at once
  (no wait) on every channel of the organization and escalates like any
  other; a signal only counts.
- **"I'm on it" ticked by default**: whoever opens it usually is the one
  handling it, so nobody is paged at 3 a.m. for something already in hand.
  Untick to call whoever is on call.
- **Only closing ends it**: no check can tell it is over.
- **MTTA starts when people were told**, after the rule's wait, not at the
  first failed check: the wait is a rule choice, not the team's reaction.
  Taking it before the message counts as zero. Measured to the first "I'm on
  it" from anyone, even if someone else took over later.
- **Means, not medians, with the counts beside them** (taken of all, ended
  and open), as Better Stack and Grafana show them. Grouped incidents and
  notices stay out, so one server down with ten products counts once.
- **Opened by hand is a kind like any other** (`manual`): the strip, the
  timeline of the Overview, the messages and the emergency page read it.

## Single sign-on with OpenID Connect (2026-12-16)

Block B item. One identity provider per organization, OIDC only for now;
Better Auth's SSO plugin (`@better-auth/sso`) signs people in.

- **Octadash manages the provider, the plugin only signs in.** The plugin's
  register, update, delete, list and domain-verification endpoints are in
  `disabledPaths` and `providersLimit` is 0: any signed-in member could
  otherwise register a provider. `packages/auth/src/sso.ts` writes
  `auth_sso_provider` with the panel's checks, so the panel and the MCP share
  them.
- **No sign-in until every email domain is proven by DNS** (TXT
  `_octadash.<domain>` = `octadash-verify=<token>`, the plugin's
  `domainVerification`). Whoever controls the domain controls its addresses;
  that is what makes creating accounts and reaching existing ones safe. A
  domain belongs to one organization; shared mail services (gmail.com and the
  like) are refused; adding a domain asks for the record again.
- **The provider speaks only for its own domains** (`resolveUser` rejects any
  other email), so it can't create an account for someone else's address.
- **Existing accounts are reached by email** (`resolveUser` returns `link`),
  even when the address was never confirmed, because on a closed install only
  the owner and invited people have accounts. With `OCTADASH_OPEN_SIGNUP` an
  unconfirmed account is refused: someone could have opened it for another
  person's address.
- **SSO creates accounts without an invitation** (the sign-up hook lets
  `/sso/*` through); the person joins with the organization's default role
  (member or admin, never owner). People already in the organization keep
  their role.
- **A new issuer, or turning SSO off, deletes the links** (`auth_account`
  rows of that provider): another provider is another `sub` space, and the
  callback id (`sso-<org slug>`) is reused.
- **Discovery is done by Octadash** with the plugin's `discoverOIDCConfig`,
  after checking that the issuer is https and resolves to public addresses.
  Providers inside a private network go in `OCTADASH_SSO_TRUSTED_ORIGINS`
  (also Better Auth's `trustedOrigins`, which it needs on every sign-in).
- **The client secret is kept by Better Auth in `auth_sso_provider`**, like
  the OAuth tokens in `auth_account`; the panel never shows it again.
- **MCP and API: `sso` (read) and `verify_sso_domains`.** Setting it up takes
  a secret and lets a provider create accounts, so it stays in the panel
  (`panel_page sso`), like members and invitations.
- **Two-step sign-in**: the provider's own second step counts; Octadash's
  code stays on the password sign-in. When owners can require two-step
  sign-in for an organization, an SSO sign-in should count as meeting it.
- **Tested** against an OpenID provider started inside the test
  (`oauth2-mock-server`), the whole browser trip included, in the CI job that
  has Postgres.
- **Next:** SAML (the plugin has it) and SCIM provisioning; an option to make
  SSO the only way in for the organization's domains.

## Status page subscribers and repeating maintenance (2026-12-16)

The two "next" items of the status page line, decided by the pattern already
approved (Statuspage, Better Stack, Instatus), nothing left open.

- **Subscriptions need an email channel of the owner**, chosen per page.
  Mail goes from their own account and sender; no channel, no form. The
  install never sends from an address of its own.
- **Double opt-in.** Nothing but the confirmation reaches an address until
  its owner presses Confirm on the page the link opens (a button, not the
  link, so mail scanners cannot confirm or unsubscribe). Not confirmed in 7
  days: deleted.
- **Same answer for every address** (new, waiting, confirmed), a hidden field
  for bots and a limit per visitor and per page, so the form cannot reveal
  who subscribed or flood an inbox.
- **What sends mail:** each incident update, to those following a system it
  affects (the whole page when it names none), and each new maintenance
  window still to come, to those following a system it covers. Editing a
  window sends nothing. Systems are sent by position on the page, never by
  monitor id.
- **One-click unsubscribe** (RFC 8058 header and a link in every mail).
- **Outbox in Postgres** (`status_notification`, `status_delivery`): the
  write that triggers mail adds one row in its transaction; the worker's
  notify loop expands it per subscriber and sends up to 100 a minute, three
  tries each. Ten incidents on eight products is rows, not a burst.
- **Repeating windows: daily or weekly, optionally until a day.** The row
  holds the next occurrence; when one ends, the worker copies it into the
  history and moves the row on at the same wall-clock time in its time zone
  (daylight saving kept). Skip moves on; End now copies what happened and
  keeps the series. A window must be shorter than its period. Monthly and
  cron-like rules stay out until someone asks.

## Single sign-on with SAML (2026-12-16)

Next step of the SSO item, on the OpenID Connect base. Decided by the pattern
already approved (Okta, Entra ID and Google Workspace apps; the SAML2Int
profile), nothing left open.

- **Same provider slot, a protocol choice.** An organization still has one
  identity provider; the form chooses OpenID Connect or SAML 2.0. The domains,
  their DNS proof, the role for new people and `resolveUser` are shared.
  Switching protocol, or a new IdP entity ID, forgets the links (another
  subject space); the domains stay proven.
- **Metadata in, by address or file.** The address is read with the issuer's
  rules (https, public host or `OCTADASH_SSO_TRUSTED_ORIGINS`, no redirects,
  100 KB) and again on every save, so a rotated certificate is one click; a
  pasted or uploaded file wins over the address. Metadata with a DOCTYPE, no
  HTTP-Redirect sign-in address or no signing certificate is refused.
- **Octadash's entity ID is its metadata address**
  (`/api/auth/sso/saml2/sp/metadata?providerId=sso-<org>`), the ACS is the
  plugin's (`/api/auth/sso/saml2/sp/acs/sso-<org>`): both fixed per
  organization, known before saving.
- **Strict answers:** signed assertions required (`wantAssertionsSigned`),
  NameID asked as the email, only answers to a request Octadash sent
  (`InResponseTo`, IdP-initiated off), timestamps required, each assertion
  used once (the plugin's replay check), audience and recipient checked.
  Signed AuthnRequests are not offered: metadata that asks for them is
  refused with a message, since the provider's signature is what protects
  the sign-in.
- **Certificate end shown**, with a warning 30 days before; the panel and
  `sso` tool report it.
- **Single logout and encrypted assertions left out** until someone asks:
  sessions end in Octadash, and the answer travels over https to the ACS.
- **Tested** with a SAML identity provider made inside the test (samlify,
  a throwaway key and certificate from `openssl`): sign-in, a new person, an
  existing account, an address outside the domains, a forged signer, an
  unsolicited answer and an edit that changes the provider.

## Explain an emergency with AI (2026-12-16)

- **Own key, off by default, pasted only in the panel.** One provider per
  organization (OpenAI, Anthropic or OpenRouter) in Settings › AI, owners and
  admins only; the MCP can turn it on or off and change the model, never set
  the key. Suggested models: `claude-opus-5-5`, `gpt-6.2-sol`,
  `anthropic/claude-opus-5.5` (checked against the providers' lists on
  2026-12-16).
- **Plain HTTP, no SDK**: three providers, one call each, a JSON schema for the
  answer. The bundles stay small and nothing new needs a native addon.
- **Runs in the web process, not the worker**: the person waits for it and the
  web already reads every area; the action returns at once and `after()`
  finishes the call. A lost call (restart) shows as failed after 5 minutes
  instead of a job queue.
- **Answer shape**: up to three hypotheses, each "may be", with its evidence
  and what to check, plus what data was missing. The prompt forbids facts not
  in the evidence and saying it acted.
- **What is sent**: the emergency's product only, 30 minutes before to 15
  after (deploys 6 hours before), people's names left out. Log lines and
  error messages go as they arrived; the docs and Settings › AI say so.
- **Cost**: each explanation keeps its tokens and cost (OpenRouter's billed
  cost, otherwise the list price) and is also written to `ai_calls` as
  `origin = 'octadash'` under the emergency's product, so Costs shows it as
  Octadash's own spend without a new screen.
- **Later**: metric series in the evidence, the post-mortem draft, the fix as
  a pull request.

## Requiring two-step sign-in and resetting it (2026-12-16)

The rest of block B's access work: an owner can require two-step sign-in for
the organization and reset a member's.

- **What counts as two steps**: a TOTP app code, a passkey, or an account that
  signs in only with Google or GitHub (those providers have their own second
  step, and Octadash can't add one to them). A password-only account does not.
- **Required means a gate, not a lockout.** `organization_settings.require_two_factor`;
  `requireOrg()` returns `needsTwoStep` and the panel layout shows only the
  passkey and app-code cards (the same component as the profile) with a sign-out
  button. Server actions and route handlers refuse through `requireTwoStepDone()`
  and `signedInOrg()`; the MCP and the REST API refuse that person's tokens, so a
  token made before the rule can't skip it.
- **The owner goes first.** The switch refuses while the owner's own sign-in is
  password-only, so turning it on can't lock out the only person who can turn
  it off.
- **Reset is for a lost phone or passkey**: it deletes the person's
  `auth_two_factor` row and passkeys and sets `twoFactorEnabled` to false, in one
  transaction. Only an owner, never on themselves, and only when the requester
  owns every organization the person is in: a user's sign-in is shared by all
  their organizations, so the owner of one can't weaken another's.
- **Not done**: requiring it per role, a grace period before the gate, and an
  email to the person when their two-step sign-in is reset.

## Chat buttons and new channels (2026-12-16)

Block B item: Slack, Discord and ntfy channels, and "I'm on it" and "Resolved"
in Slack, Discord and Telegram messages.

- **A press is the panel's action, by a member.** Anyone in a Slack channel or
  Telegram group could press, so a chat person must be linked to a member
  first (`chat_link`, per organization). The first press answers only to that
  person with a signed link (30 minutes); they sign in, confirm, and the press
  is done. Read-only members can link but not press; someone who left stops
  counting at once. Seen in PagerDuty and incident.io; Better Stack does the
  same with an account connection.
- **Buttons name the message, not the emergency.** One message can be about
  ten emergencies, and Telegram allows 64 bytes per button. Each `notification`
  row now gets its id before sending, and the buttons carry it; a press acts
  on the open emergencies of that message, and only through the channel that
  sent it.
- **One address per channel** (`/api/chat/<chat>/<channel id>`): the channel's
  own signing secret (Slack), public key (Discord) or a secret derived from
  `OCTADASH_SECRET` (Telegram's `secret_token`) proves each call. Nothing new
  is stored.
- **Slack through an incoming webhook**, not a bot token: it is the simplest
  app to make, and Slack sends presses on those messages to the app's Request
  URL; the message is updated through the press's `response_url`.
- **Discord through a bot for buttons**: a plain channel webhook cannot carry
  buttons that call back, so it stays as the no-buttons option.
- **Telegram buttons are a switch, off for existing channels**: Octadash must
  take the bot's updates (a webhook), which stops "Find it for me" and any
  other use of that bot. The form says to use a bot made only for Octadash.
- **"Resolved" closes by hand** with the note "Resolved in Slack", the same
  as "Close anyway" in the panel; every channel then gets the resolved
  message.
- **ntfy** has no buttons that call back with a person, so it gets a link to
  the panel and priority 5 for emergencies.
- **Not now:** updating chat messages when someone takes an emergency in the
  panel, and Microsoft Teams. Linking chat accounts has no MCP tool: like
  passkeys, it is the person's own sign-in.

## End-to-end tests and accessibility checks in CI (2026-12-16)

- **Playwright against the built panel, inside the check job**, after
  `pnpm build`, on a database of its own (`octadash_e2e`): the unit and
  database tests leave rows behind, and the first flow sets up an empty
  install. Same services, no second build.
- **Flows people depend on, one file each, in order**: first run and products,
  a viewer limited to one product, an emergency opened by hand (take, note,
  close), required two-step sign-in. What a browser can't do quickly (a TOTP
  code) is set in the database, and the file says so.
- **axe on every main screen, WCAG 2.1 A and AA, zero violations.** A new
  screen goes in the list. The first run found a production bug (every list in
  the message files had become an object, so empty areas failed to render) and
  two AA issues (the product picker's name hid the product, links told apart
  only by colour).
- Not yet: the ingest and the worker in the browser flows (data arriving,
  an emergency opened by a monitor), and checks of the screens with data.

## Heartbeat run time and exit codes (2026-12-16)

- **`/start` marks a run, never counts as a ping.** A job that starts and
  hangs is still late once its time and grace pass, as before. The start is
  kept in Valkey (`octadash:hbs:`, 3 days), like pings.
- **Run time lives in its own column (`run_ms`)** of `uptime_checks`, not in
  `duration_ms`, so a backup that takes 40 minutes never moves the response
  time medians of the Overview and the product page.
- **A start belongs to a run only when it came after the previous ping or
  failure**, and a run longer than two days is not timed: a forgotten
  `/start` never gives a ping a made-up duration.
- **`/<exit code>`** lets a shell script send `$?` as is: 0 is a ping, 1 to 255
  a failure whose output starts with `[exit code N]`; anything else is a 400.
  Same shape as Healthchecks.io, so scripts written for it need only the URL.
- No new "run too long" alert yet: the grace already bounds a hung run. A
  limit on the run time itself waits for someone who needs it.

## Service levels: SLA and SLO (2026-12-16)

- **Measured in time, not in checks.** A new table, `monitor_outage`, keeps
  each stretch a monitor was down. It is written in the same transaction as
  the monitor's state (`setMonitorStatus`), so the report and the board never
  disagree, and a check every minute weighs the same as one every hour. The
  worker's notify loop (`syncOutages`) ends the outage of a paused monitor and
  opens one for a monitor watched again while still down.
- **Past months come from the down emergencies** already kept (opened and
  resolved times). Outages inside a maintenance window opened no emergency, so
  they are missing from the backfill, which is right: windows do not count.
- **Maintenance leaves out both the outage and the time.** A window on a
  monitor counts for that monitor only; a window on the whole product counts
  for the product and all its monitors.
- **A product is down while any of its monitors is down**, the union counted
  once. Monitors weigh the same; no weights or "critical" monitors yet.
- **Calendar months in the organization's time zone**, the current one up to
  now. Time before a monitor existed does not count; monitors deleted since
  leave the report (their outages go with them).
- **Targets are optional**, on the product and on a monitor (a monitor without
  its own answers to the product's), stored as a percent with up to three
  decimals. The report says met or missed and the downtime the target still
  allows (the error budget). No alert on burning the budget yet: the
  emergencies already tell when something is down.
- **Where it shows:** a Monthly report page under Uptime (every product, a
  group, one product), CSV at `/api/v1/export/sla`, MCP `service_levels` and
  `set_slo` (and the REST API through them), and the daily summary on the
  first day of each month.

## Runbooks per monitor and per kind of emergency (2026-12-16)

What to do when an emergency opens, written once and shown where it is needed.

- **Two places, one answer.** A runbook per kind of emergency for the whole
  organization (Settings > Alert rules > Runbooks, the `alert_rule.runbook`
  column) and one per monitor (`monitor.runbook`, in the monitor form). The
  monitor's wins when it goes down (or a heartbeat misses): it knows the exact
  service. Its other emergencies (certificate, slow) use the rule's, since the
  monitor's text is about it being down. A product's own rule can carry one
  too (through `set_alert_rule` with a product); without it the organization's
  applies. No per-product screen yet: nobody asked, and the rule row already
  holds it.
- **Shown live, sent as copied.** The emergency page and `open_emergencies` read
  the current runbook (`currentRunbook`), so a fix written during the emergency
  shows at once. The opening message uses the copy saved in `incident.data` when
  it opened, so a later edit doesn't rewrite history.
- **Plain text, not Markdown.** Up to 4,000 characters; web addresses become
  links on the page. No HTML or Markdown means nothing a runbook says can inject
  markup. The message carries the first 1,200 characters and points to the page
  for the rest, under the 4,096-character limit of Telegram.
- **Notices have none.** "New issue" is a notice, not something to act on.
- **Not done**: a safe action button on the emergency (a webhook run on a
  person's click) stays in the backlog as its own item.

## Time per stage and a slow line per monitor (2026-12-16)

- **Measured on our own connections.** A site or `/health` check now goes
  through undici's `fetch` with one agent per check and a connector of ours:
  it connects to the address the SSRF check already resolved (no second lookup,
  so the server checked is the server reached), and times the TCP connection
  and the TLS handshake. DNS is the time of that lookup; the first byte is the
  rest until the headers. Redirect hops add up. No connection is reused, so the
  numbers are what a first visitor pays, every check.
- **Stored, not shown everywhere.** Four nullable columns on `uptime_checks`
  (`dns_ms`, `connect_ms`, `tls_ms`, `first_byte_ms`). Null means the stage did
  not happen (an IP, plain http) or was not measured (TCP/UDP, probes in other
  places, which still send the total only). The board shows the medians in a
  popover on the response time; `uptime_status` returns them.
- **Slow has two meanings, kept apart.** Without a line the board keeps its
  guess (last hour ≥ 2 s and ≥ 2× usual) and nothing alerts: a guess must not
  wake anyone. With `monitor.slow_ms` (100 ms to 60 s), the board uses it and
  the new rule `monitor_slow` (a signal, 5 checks in a row by default) opens
  "Monitor slow". It ends at the first answer under the line, and silently when
  the check fails, because down is its own emergency and "fast again" would be
  false.
- **A restart does not strand it.** The scheduler starts each monitor's run at
  "unknown", so the first fast answer after a restart still closes a "slow"
  left open. Pausing a monitor or removing its line closes it quietly.
- **Not done**: stages from the probes in other places, and per-stage lines
  (a DNS line, a first-byte line); the total is what a visitor feels.

## DNS monitors and the DNS answer changed notice (2026-12-16)

- **A monitor kind, not a security check.** `dns` joins site, health,
  heartbeat, TCP and UDP: target `dns://host/TYPE` in `url` (A, AAAA, CNAME,
  MX, NS, TXT), so every list, export and API that reads `url` keeps working.
  It goes through the same up/down pipeline, rule `monitor_down` included. The
  value it must answer reuses `keyword` (case ignored, a record contains it).
- **Resolved by the server's own resolver, once, no cache of ours.** Node's
  `Resolver` with one try and the monitor's timeout. Custom name servers
  (asking 1.1.1.1 or the domain's own NS) are left for later: what matters
  first is what the server, and so the visitors near it, get.
- **A change needs two looks.** Records are sorted and cleaned (lower-case
  names, no final dot) and compared as a set. A new answer must come back on
  the next check before it counts, so one stale cache answer says nothing; a
  failed check forgets the candidate. The kept answer lives in
  `monitor.dns_answer`, so a restart does not re-alert, and it is cleared when
  the name or record type is edited (the first answer of a target is only
  kept, never told).
- **The change is a notice, on by default.** `dns_changed` joins
  `NOTICE_KINDS`: one message with the old and new records, never on the strip
  or the timeline, closed once sent. On, because a change nobody made is how a
  hijack or a wrong registrar edit shows first; a rotating pool is better
  watched with an expected value and the notice off.
- **Not from probes.** DNS monitors are left out of the probes' list: a probe
  of an older version would read `dns://` as a page and call it down from its
  place.

## Ping monitors and the route on an emergency (2026-12-16)

- **The system's tools, not raw sockets.** Node has no ICMP socket, and the
  image runs as `node`, not root. `ping` (iputils) uses the unprivileged ICMP
  echo socket Docker opens to containers by default, and `traceroute` sends UDP
  and reads the ICMP errors back; both are now in the image (a few hundred KB).
  Without them the code returns null: a ping monitor reads "Ping is not
  installed", the emergency simply has no route.
- **Ping is a monitor kind** (`ping://host`): three echoes 200 ms apart, up on
  one reply, the average round trip as the response time. The name is resolved
  and refused when private, like every other target. Checked from the install
  only, like DNS (older probes would read it as a page).
- **The route is evidence, gathered after the emergency opens.** A traceroute
  takes up to ~40 s, so it never delays the alert: it runs in the background,
  only for the address the check actually reached (public, already resolved),
  at most 4 at a time (when many products fall together the first ones tell the
  story), and lands in the incident's data as `evidence`, merged into the JSON
  so nothing else in it is touched. The emergency page names the last router
  that answered; `open_emergencies` returns it in `details`.
- **Not done: the screenshot of the page.** It needs a headless browser in the
  worker image (hundreds of MB, a sandbox to keep up to date, a page that may
  run anyone's scripts). It stays in the backlog until the probes can take it
  in a separate, optional image.

## Security step 3: active checks, dependencies, failed logins (2026-12-16)

- **Active checks only on proved domains**, as step 2 prepared: the monitors'
  addresses and the subdomains assigned to the product, up to 20 per product
  a day. A file counts only when the answer is the file (`NAME=value` lines,
  `[core]`, SQL text), never a page that answers every path, and no redirect
  is followed. Source maps are low (many publish them on purpose).
- **Ports: connect and leave, critical when open**, once per server address.
  The server Octadash runs on (what `OCTADASH_URL` resolves to) is not judged:
  from inside, its firewall does not apply. A remote probe is frente 40.
- **Dependencies from a read-only GitHub token of their own**, not the deploys
  webhook nor the issues token: deploys only know repositories that deploy
  through GitHub (Coolify ones never show up), and an issues token should not
  also read code. Repositories come in not assigned, like subdomains; only
  assigned ones are read, once a day with the product's checks.
- **Lockfiles read as text, never installed**; only package names and
  versions go to OSV.dev, which covers GitHub, PyPI, Go, RubyGems and more.
  One finding per vulnerable package at its worst advisory's severity
  (unknown counts as medium). Only vulnerable packages travel to
  `recordFindings`, so a repository with thousands of packages stays cheap.
- **Failed logins: the event is picked by a person**, like activation: the
  panel offers names that look like one, never picks. The signal compares the
  last hour with the hourly normal of the week (a quiet week counts one an
  hour) and needs 20 failures and 5 times normal by default.

## Data quality, a new area (2026-12-16)

- **A menu item after Logs, not an area a product turns on**: it reads every
  kind of data, like Security reads the monitors. Every product, a group or one.
- **Findings first, numbers after**: what to fix (most serious first), then
  what each product sends, delays and copies, sources, and what was left out
  with its reason (the `dropped:` rows of `received`). Errors going quiet never
  counts as a problem.
- **Cost bounded at any size**: copies, test data and missing properties read
  a share of a busy product's events chosen by `cityHash64(uuid)`, so about 2
  million rows a day per product at most; a copy keeps its id and lands in the
  same share, so the estimate of copies holds. Missing properties compare only
  the day before with the last 24 hours, on the 30 busiest events.
- **Invalid requests counted per source** in the Valkey ingest counts
  (`invalid`), only when the key could be read (header or body); a body too
  broken to read has no key and counts nowhere. Requests, not items.
- **"Products stopped together" is one signal per organization**, attached to
  the product that stopped first and naming all of them (an incident needs a
  product). Only steady products count (events in 20 of the 24 hours before),
  each quiet after 30 minutes or three of its usual gaps. Arrivals come from
  the worker as it writes events (Valkey, like services heard), so the check
  every 5 minutes reads no events; the rhythm comes from ClickHouse once an
  hour. When every steady product stopped, the text points to the ingest.

## AI calls taken apart (2026-12-16, mutirão)

- **Who and what made each call are columns of `ai_calls`**, not a lookup in
  the raw rows: feature, person (coded like every person id), conversation,
  agent, kind of output, reasoning tokens, time to first token, rate limited
  and answered by another model. A grouping always keeps the calls that did not
  say as a "not said" row, so every tab adds up to the same total as the table
  above it.
- **Fallback means another model, not another version.** The provider prefix
  and a date or version at the end are stripped before comparing what was
  asked with what answered, and `auto` is never a fallback.
- **Tools come from the traces**, read at query time (`execute_tool` spans and
  MCP `tools/call`), so nothing new is stored for them.
- **Left for later, with reasons.** The budget alert through channels: the
  monthly forecast is computed in the panel (Costs), and the worker would need
  the same math in a shared package first. Margin per AI user: the person id of
  AI calls and the customer id of payments are different keys; per customer
  (`$customer`) already crosses AI cost with revenue in Cost and margin by
  customer. Retries: no convention says that a call is a retry yet.

## Open an issue in GitHub, Linear or Jira (2026-12-16)

Second half of the block B line "deploy marks, and an issue opened outside".

- **Create only, by token, one place per connection.** A GitHub fine-grained
  token with Issues on one repository, a Linear personal key with Read and
  Create issues, a Jira Cloud API token with its e-mail. Each connection
  holds one place (repository, team key, project key); several places are
  several connections. OAuth apps would need a registered app per install, a
  poor fit for self-hosting; tokens are what Coolify and Sentry self-hosted
  ask too.
- **Jira Cloud only** (`*.atlassian.net`): a fixed host keeps a typed address
  from reaching inside the network. Data Center can come later with the same
  private-address rule as monitors.
- **The draft is editable and always links back.** The panel shows the title
  and text Octadash wrote (error with stack top, or emergency with deploys
  before it); the link to Octadash is added if the person removed it.
- **Any member can open; owners and admins connect**, as with taking or
  resolving issues. The MCP tool needs write on errors, and on alerts too for
  an emergency; connecting answers with the panel page (a token never goes
  through the chat).
- **Links are kept in `external_issue`** and stay when the tracker is
  removed. No sync back (closing on the tracker does not resolve the error):
  that needs reading the tracker, left for later.

## Logs: patterns, request ids, own masking, outbound calls, volume signal (2026-12-16)

Front 32 of the December push, the Logs rows of the backlog. Live tail, saved
searches with alerts, trace links and the default masking were already there.

- **A pattern is the line with numbers and hex ids blanked, first 200
  characters, and its id the first 12 hex of its MD5.** The same rule runs in
  ClickHouse (search, Patterns) and in the ingest (drop rules), so "Stop
  storing" leaves out exactly what `pattern:<id>` finds. No column or
  migration: the shape is computed at query time over the period searched.
- **Hiding is a search term (`-pattern:<id>`), stopping is a drop rule.**
  Hiding changes nothing stored and can be saved as a search; stopping adds a
  counted drop rule to each source that sent the pattern, undone in Usage and
  limits. Lines already stored stay (nothing received is deleted).
- **`request:<id>` reads the trace id or the usual request id attributes**
  (`request_id`, `x-request-id`, `correlation_id` and variants, including
  OpenTelemetry's header form `["id"]`). No new column: frameworks name it in
  many ways, and an attribute map lookup on 14 keys is cheap on one product.
- **Masking per source adds, never removes.** Attribute names (value becomes
  `[secret]`) and key prefixes of 3+ characters (word becomes `[key]`). No
  regular expressions from users: one bad pattern could stall the ingest. The
  defaults cannot be turned off.
- **Outbound calls are client and producer spans grouped by where they went**
  (db.system and host, server.address, peer.service, URL host, else the span
  name). Marked slow at p95 of a second or more.
- **Logs out of normal is one signal with two reasons.** Volume (5× the same
  hour on the last 7 days, 1,000 lines) or errors (10% of the lines, 5× the
  usual share, 50 lines). Needs lines at that hour on 3 of the 7 days, so a new
  product stays quiet. A drop in volume is not judged here: Service went quiet
  already covers a service that stops. Checked every 5 minutes, each day read
  as its own one-hour range.

## Monitoring as code (2026-12-16)

- **The server plans and applies, the CLI only reads the file.** `plan_config`
  and `apply_config` compare and change on the server, through the same tools
  the panel and MCP use (each change keeps its own audit line). The CLI
  (`npx octadash`, the unscoped npm name we hold) parses YAML or JSON and calls
  the REST API, so a new monitor kind or setting works without a new CLI, and
  an AI assistant can apply a file the same way.
- **A field left out is not managed.** The file says what it wants to set, not
  everything there is, so a short file never resets the rest. Clearing is
  explicit (`keyword: ""`). Names are the keys: products, monitors and channels
  are matched by name; renaming in a file is a new item.
- **Deleting only with `--prune`, and never products or channels.** Prune
  deletes the monitors (and resets the product rules) of the products the file
  lists with a `monitors` (or `rules`) list; deleting a product or a channel
  from a file would lose data or secrets by accident.
- **Channels stay in the panel.** Their tokens and addresses never go in a file;
  the file names channels, turns them on or off and sets their language. A
  channel the panel does not have is an error, not a create.
- **Errors stop the whole plan**, so a typo never applies half a file. A
  read-only token can still plan (what it may not change comes back as
  `refused`), so pull requests can be checked without a token that writes.
- **`${NAME}` in the file reads the environment**, so one file serves staging
  and production. A missing variable is an error, never an empty value.
- **First npm publish of `octadash` 0.1.0 needs the owner** (trusted publisher
  for `publish-cli.yml`, as with the SDKs); until then the docs show
  `npx octadash`, which is the placeholder 0.0.1.

## Store sales (2026-12-16)

- **Read from the standard ecommerce events, no new SDK call.** Segment and
  PostHog names, their snake case, GA4 and Shopify web pixel names all map to
  the same five steps, so a store keeps the events it has.
- **An order counts once, by its order id** (`order_id`, else GA4's
  `transaction_id`, else the event itself): the first event wins, so a
  purchase sent by the browser and the server is one order.
- **Exact decimals per currency.** Amounts are read as Decimal(4) from the
  event, summed per currency and shown as sent, with cents; currencies are
  never added together or converted. Refunds are shown apart, not netted.
- **A visit is a person's day**, as on Traffic (the script keeps no session);
  channel and device come from the visit's first page view, so a purchase sent
  by the server counts for that person's visit that day.
- **Its own page under Product usage** (`/usage/sales`), not a new area: the
  data are product events, and stores are one kind of product among many.
  The MCP tool is `sales`. The "errors + abandoned checkout" diagnosis is left
  to the cross-signal front.

## Money in depth (2026-12-16)

- **A page under Money, not more cards on it.** Money already holds the period
  numbers, MRR movements and (front 26) payment problems; retention, fees per
  method, concentration and cohorts need months of history and read better
  together. "In depth" next to the period opens it for every product, a group
  or one product, with the same period.
- **NRR and GRR come from the MRR movements Money already shows**, per
  customer, so they always agree with "How MRR moved": NRR = (start +
  expansion − contraction − churn) / start, GRR the same without expansion and
  capped at 100%. New and reactivated customers stay out, as in ChartMogul.
- **LTV = ARPU / monthly customer churn**, churn scaled to 30 days from the
  period. With no churn in the period LTV is not shown (it would be infinite)
  and the page says why. CAC and payback wait for acquisition cost, which
  Octadash does not read yet.
- **Fee share only over charges whose fee the gateway reported**, so a gateway
  that does not say (or a charge read before the fee was known) never lowers
  the share; those charges are counted and noted under their method.
- **Cohorts by month of first payment, last 12 months, at today's rate.** The
  first payment is the first ever, so an old customer never shows as new.
  Converting every month at one rate keeps exchange moves out of the shares;
  the period on top does not change cohorts.
- **Recovered charges per subscription, not per charge.** A gateway retries a
  failed renewal several times; counting charges would make one late payer look
  like four failures. A subscription whose charge failed in the period is
  recovered when a charge on it is paid within 30 days of the first failure,
  open while those 30 days run, lost after. Octadash only reads: dunning
  e-mails stay with the gateway.
- **Balance read live from the gateway, not stored.** Stripe's `/balance`
  (available and pending) and Asaas's `/finance/balance` plus the card payments
  confirmed and waiting to be credited (`/finance/payment/statistics?status=
  CONFIRMED`, net). Shown per account in its own currency, never converted or
  summed with revenue; an account serving several products shows its whole
  balance. Paddle and RevenueCat have no balance to read.
- **Not done here**: revenue by plan, country and channel (payments do not keep
  the plan or the customer's country yet), payout delay, cancellation reasons,
  burn and runway (Result already has margin; runway needs a cash figure beyond
  the gateways), credits left from a usage event. They stay in the backlog.

## Provider status as a monitor (2026-12-16)

From the "Asked by the maintainer's products" table: know when OpenAI, Vercel,
Stripe or another provider is down, apart from the product's own downtime.

- **A monitor kind, `status`**, not a new area: it reuses the Uptime board,
  maintenance windows, status pages, the MCP `create_monitor` and the alert
  routing. The check reads the Statuspage JSON (`/api/v2/summary.json`, served
  by Atlassian Statuspage and incident.io) and is down on `major` or
  `critical`; `minor` and `maintenance` stay up, with the provider's words kept
  in the check's answer.
- **Known providers checked on 2026-12-16**: OpenAI, Anthropic, Vercel,
  Cloudflare, GitHub, Supabase, Asaas and RevenueCat serve the JSON. Stripe's
  page is not readable (its JSON is stale since 2024), so Stripe counts its API
  `/healthcheck` answering 2xx. OpenRouter (Datadog page), Paddle and Resend
  serve no JSON; they can be watched as a site monitor.
- **A signal, not an emergency**: a down provider opens `provider_down`, a
  signal by default, because the product's owner can't fix it. The rule can be
  raised to an emergency like any other.
- **Counts in the product's uptime.** Leaving provider monitors out of every
  product aggregate (dot, uptime %, response, history bars, daily summary) needs
  a filter in each ClickHouse query; a product of its own keeps them apart
  today. Read from this server only: probes in other places skip them.

## Provider status: Datadog pages, Stripe's page and chosen parts (2026-12-16)

- **Stripe is read from its status page.** `www.stripestatus.com/api/v2/summary.json`
  is live (updated the same day, with incidents of the day before), so the
  earlier "stale since 2024" did not hold. Monitors made with
  `api.stripe.com/healthcheck` keep checking the API; new ones read the page.
- **Datadog status pages are read too** (`/config.json`, OpenRouter's): groups
  of components and no overall indicator, so the page's state is its worst
  part (major outage is critical, partial outage is major, degraded is minor).
- **22 known providers**, all read live on 2026-12-16: payments, AI, hosting
  and data, tools. Anthropic's page moved to `status.claude.com`.
- **Parts, by name** (`monitor.status_parts`, "Group › Name"): with some
  chosen, only a partial or major outage of those parts is down, and the page's
  overall indicator is ignored. Cloudflare lists 479 parts, one per city, and
  Twilio 229: the whole page would raise a provider's outage for a city the
  product never uses. Parts are kept by name, not id, because Statuspage and
  Datadog ids are not stable across their exports and a name is what a person
  and an AI app can read; a renamed part shows as "no longer on the page"
  instead of silently matching something else.

## CPU and memory per container (2026-12-16)

- **From Docker stats, not from Coolify**: Coolify's API has no usage numbers.
  One OpenTelemetry Collector per server (`docker_stats` receiver, image
  pinned in `packages/snippets/src/container-stats.ts`) sends them as ordinary
  metrics, so they are kept, charted and alerted on like any other.
- **Matched by name across the organization**: a server runs containers of
  several products, but the collector sends with one source key. The
  Containers table reads the org's metrics of the last 10 minutes and gives a
  Coolify item every container whose `container.name` holds its id (Coolify
  names containers after the resource uuid), adding up a service's containers.
- **CPU is percent of one core** (Docker's own reading), memory in bytes with the
  share of the limit. No new alert rule: a metric alert on
  `container.memory.percent` per `resource.container.name` does it.

## BullMQ queues as metrics (2026-12-16)

- **In the Node SDK, not in Octadash**: Octadash can't reach a product's Redis,
  and must not ask for it. `octadash.watchQueues(queues)` (0.4.0) reads
  `getJobCounts` and the oldest waiting job every 30 seconds and posts
  OpenTelemetry gauges (`queue.jobs` by `queue` and `state`,
  `queue.oldest_waiting_seconds` by `queue`) to the ingest's OTLP route.
- **No BullMQ import**: any object with `getJobCounts` works, so the SDK keeps
  no dependencies, and other queue libraries can be wrapped.
- **No new screen or rule**: Logs › Metrics charts them and a metric alert per
  `queue` watches them; the docs give the two alerts that matter (jobs stopped
  moving, jobs keep failing).

## Crash-free sessions (2026-12-16)

- **From what the React Native SDK already sends**: its events carry the
  session id, and its errors carry it in `extra.session_id`. A crashed session
  is one with a `fatal`, unhandled error. No SDK change, no new table: one
  query on `events` and `errors` (`crashFreeSessions`).
- **By app version**, the `$app_version` of the session's events, so a release
  that crashes more stands out; under 99% reads as a warning.
- **Not counted**: native crashes the Sentry SDK reports (they have no session
  of ours). Sentry's own session envelopes are kept in `received`; reading
  them would cover apps on the Sentry SDK, later.

## Post-mortems (2026-12-16)

- **One per incident, its own table** (`postmortem`): summary, impact, cause,
  what fixed it and actions (`[{ text, done }]`). The timeline is not copied:
  it is read from the incident's record, which nobody edits, so the post-mortem
  always shows what really happened.
- **Three states**: draft, review, done. Done keeps who and when; going back
  clears it. Anyone who can act on emergencies moves it, so a team of one is
  not stuck waiting for a second reviewer.
- **Two people at once**: a save carries when the editor last read it; a newer
  save in between refuses it (the person copies and reloads) instead of erasing
  the other version.
- **AI draft fills only the empty parts**, actions only when there are none,
  so it never replaces what someone wrote. It saves the form first and the
  editor is read-only while it runs. It reads the same evidence as Explain,
  plus the last explanation's hypotheses, and its call is kept in
  `incident_explanation` with `purpose = 'postmortem'`, so cost and "one at a
  time" work as for Explain.
- **Copy as Markdown** instead of a public page or PDF: it goes to a wiki, an
  issue or a chat as is. Tickets to Linear or Jira come from the emergency's
  "Open issue" (issue trackers), not from here.

## Servers, databases and backups (2026-12-16)

- **One collector per server for the server and its containers.** The Docker
  stats collector of the Containers table also runs the host metrics receiver
  (the server's root mounted read only at `/hostfs`, the host's network), so a
  person installs one thing. The snippet is now `server-stats`. A server
  belongs to the product whose key its collector uses.
- **Disk filling up** is an emergency rule (48 hours, or 90% used): a
  straight line through the hourly means of the last three days, from 6 hours
  of history. Checked every 30 minutes. It stays open until there is some room
  (hours × 1.5 and 2 points under the limit), so a disk at the edge does not
  flap; closed by hand, it waits a day. A disk that stops sending closes.
- **Postgres through the collector's PostgreSQL receiver**, not a connection
  from Octadash: Octadash never holds a database password of the products, and
  the collector already runs next to the database. Slow queries come from
  `pg_stat_statements` as `db.server.top_query` events, kept with the logs (no
  new table); the panel adds up their calls and time. A database server is
  named by the address the collector reads it at (`postgresql.server`), since
  the collector's own host name is a container id.
- **Queues**: BullMQ from @octadash/node (frente 19) covers "size, oldest job,
  failures" for now; pg-boss and others later.
- **Backups shown from a record the command writes** (`backup_run`), not by
  listing the bucket from the panel: the web role may not have the backup
  bucket's keys. A backup leaves the table's rows out of its own dump.
  `octadash verify` reads the Postgres dump to the end and restores ClickHouse's
  structure into a scratch database, never the rows: a full second copy could
  fill the server's disk. The full restore stays in CI on every change.

## Cross-signal diagnoses: sign-ups and security after a deploy, visits without sign-ups (2026-12-16)

Three rows of "Cross-signal diagnoses" in product.md, as signals next to
"More errors after a deploy".

- **Signals, on by default, never "caused".** Each one says the deploy or the
  broken sign-up _may_ explain it. A signal sends no message unless a person
  turns it into an emergency in Alert rules; a diagnosis wrong half the time
  must not wake anyone.
- **Fewer sign-ups after a deploy** compares the hours after a production
  deploy (2 by default) with the same hours of each of the 7 days before,
  judged once when the hours are over; of two deploys inside them only the
  last. It needs 5 sign-ups usually in those hours, so small products are not
  judged on noise. It ends like "More errors": sign-ups back, a later deploy, or
  a day.
- **Visits but no sign-ups** reads every product once an hour: zero sign-ups
  in the last 6 hours while page views kept 70% of the same hours of the 7 days
  before, with 3 sign-ups usually expected. It catches a broken form hours
  before "Sign-ups dropped", which needs 24 hours and 4 weeks of history; a
  product without traffic data is simply not judged (page views come from the
  same events table, browser or `$screen`).
- **New security finding after a deploy** links critical and high findings
  first seen within a day after a production deploy, one signal per deploy.
  A product whose oldest site or health monitor is younger than the deploy by
  a day is left out: its first scan finds old problems that no deploy brought.
  It ends when the findings named are fixed or accepted.
- **Left for later**: idle product cost, churn after errors, AI cost against
  revenue. They need the cost split per product and per customer to be read
  together, which is more than a check.

## Cross-signal diagnoses: charges, cancellations and AI cost against revenue (2026-12-16)

Four more rows of "Cross-signal diagnoses", as signals like the first ones.

- **Visits but no charges** mirrors "Visits but no sign-ups" on `payments`:
  no charge of any outcome in 12 hours while page views kept 70% of the same
  hours of the 7 days before, with 5 charges usually expected. A failed charge
  counts, so it never overlaps "Payments failing": this one means nobody
  reached the gateway, or the gateway's connection stopped sending (the row
  "Payment approved + webhook missing" is half of it). Renewals count, which
  is why the minimum is higher than for sign-ups (zero out of 5 expected is
  under 1% by chance, read every hour on many products).
- **Cancellations after errors** matches the subscriptions that ended in 7
  days (the customer's choice or not known; involuntary ends are "Churn +
  failed charges") with the customers the errors hit in 4 weeks, through the
  `customer` tag hashed with each gateway connection, the way Errors marks
  paying customers. It needs 3 ended and half of them hit, and that share at
  least twice the share of paying customers hit: errors that hit everyone say
  nothing about who left. It names the three issues that hit the most of them.
- **AI cost growing faster than revenue** compares the AI calls the apps
  reported (US dollars) and revenue less refunds (the organization's currency,
  at the day's rate) of the last 7 whole days with the weekly average of the 4
  weeks before: AI 50% over, at least US$ 10 a week, and revenue up less than
  half as much. Growth rates do not depend on the currency, so the two are
  compared without converting; the share of revenue it shows is converted.
  Bills and fixed costs stay out: they do not move with use week to week.
- **Fewer people activate** was built here too, but the same rule
  (`activation_dropped`) came first in #205, so this pull request leaves it
  to that one.
- **Not built**: "Certificate expiring + high traffic" adds nothing a person
  would do differently, since an expiring certificate is already an emergency
  7 days ahead on every site; "Disk growing + logs spiking" needs the disk and
  the logs of the same machine, and the logs Octadash receives do not say which
  disk they are written to. "Product with no revenue + recurring cost" waits
  for the cost split per product to be read by the worker, which today only
  Costs does.
## Customers (B2B accounts) (2026-12-16)

Block C item 2. A customer is what the glossary already called one: who pays a
product, named by the app with `$customer`.

- **One key everywhere.** Events, errors, `$cost` and AI calls all name the
  customer with the same id, ideally the gateway's, so revenue, cost and margin
  come from Costs unchanged (`loadCosts` takes the customer ids and returns
  their rows, revenue included even with no reported cost). The panel and the
  MCP show the same numbers.
- **PostHog groups are read, not stored apart.** The ingest copies the account
  from `$groups` into `$customer` when the app sent no `$customer` (group types
  customer, account, company, organization, workspace, team, tenant, in that
  order, or the only group); a PostHog exception gets the tag `customer`.
  `$groupidentify` stays in `received` and gives the display name. No group
  table: one account per event is what billing needs; several group types per
  product can come later without changing what is stored.
- **Errors by tag.** `customer` or `octadash.customer` in the Sentry tags; no
  new column.
- **Read at query time.** `JSONExtractString(properties, '$customer')` over the
  product's events in the period; a materialized column and skip index when a
  product's volume asks for it, without changing the screens.
- **Inactive**: seen in the last 90 days, quiet for the last 14. Fixed numbers
  for now; per-product settings and an alert come with activation (block C
  item 3).
- **People of a customer** show as a count (the ids are hashes). With person
  profiles on, the list of people comes from that work.

## Errors: releases, breadcrumbs and paying customers (2026-12-16)

- **Paying customer** = paid in the last 90 days in Money (the gateway id, same
  hash as Costs). An issue counts the customers it hit through the error tag
  `customer` (`octadash.customer`, PostHog `$customer` or `$groups`). The paying
  badge and sort sit in Errors; MCP shows the paying count only with Money: read,
  since it reveals who pays.
- **Releases** are read from the events (ClickHouse), not a table of their own:
  per release, events, people and issues in the period; "started" from
  `error_issue.first_release`, "came back" from unresolved issues with
  `regressed_at` whose `last_release` is that release. Clicking a release
  filters the list (`?release=`). No release page yet: the table and filter
  answer "what did this deploy break".
- **Script breadcrumbs** keep the last 30 in memory: navigation without the
  query, clicks by tag, id and classes (never text, which can hold personal
  data), fetch and XHR that failed or answered 400+, track events and
  `addBreadcrumb`. Console messages are left out for the same reason.
- **Node** takes breadcrumbs per call (`captureException(err, { breadcrumbs })`)
  instead of a global list: a server runs requests at once and a shared list
  would mix them.
- **Script resend**: failed sends (offline, 429, 5xx) wait in memory, at most
  30, three tries, on `online`, after the next send that works, or 10 and 60 s
  later. Nothing goes to localStorage: the script stores nothing without
  consent. The SDKs already retried; React Native also keeps them offline.
- The script grows from about 5.4 KB to 8.2 KB (2.2 to 3.2 KB gzipped); the
  size test now allows 9 KB.

## Saved charts (2026-12-16)

Block C's chart builder, kept to Octadash's own data.

- **Saved from a page that already reads the data**, not built in an empty
  editor: "Save as chart" on one event (Product usage) and on one metric
  (Logs > Metrics), keeping that page's split and conditions. There is no
  free query and no free-form dashboard (decided out of scope earlier).
- **Measures**: for an event, count, people (distinct, per bucket on the
  chart and once in the total) or the sum of a number property; for a metric,
  the readings the Metrics page already has. Displays: line, bars (stacked;
  a day each past two days) or one number (the period's total).
- **A chart has its own period** (today, 24 h, 7 d, 30 d, this month), always
  ending now, so the Overview and the TV can show it whatever their period.
- **Belongs to a product** (`saved_chart`), up to 30 each, in an order people
  set with arrows. Shown on the product's Product usage page, and on the
  Overview and the TV when ticked, for everyone who sees the product.
  Viewers can't change them. Audit item "Saved charts".
- **Not done**: charts over several products at once, formulas between two
  series, comparing with the period before, and charts over errors, traffic
  or money (those pages already have their own charts).

## Providers used by several products and safe actions (2026-12-16)

- **A provider monitor belongs to one product and is linked to the others
  that use it** (`monitor_user`), instead of a copy per product. Its outage
  counts in the uptime of its own product only; the docs suggest a "Providers"
  product for them. Linked products get one line under their own emergencies
  ("OpenAI, which this product uses, reports an outage now. It may be the
  cause.") and a section on the emergency page, never an emergency of their
  own: ten products that use the same provider make one signal, not ten.
- **Explain with AI reads provider outages** in the emergency's window as
  evidence, worded as "may be", like every other hypothesis.
- **Safe action on an emergency is a webhook the owner sets up per product**
  (method, address, one header kept encrypted, body), run only when a person
  clicks it on the emergency (or asks their AI app, through `run_action`).
  Octadash never runs one by itself: an action that restarts or rolls back is
  a choice a person makes. Only owners and admins set actions up, so the
  address may be private (a restart endpoint inside the same network).
- **Each run is recorded and audited**: who, when, answer code and the first
  500 characters of the answer, with the secret scrubbed from it. It also
  appears in the emergency's timeline. Redirects are not followed, a run waits
  15 seconds at most, and the same action on the same emergency runs once a
  minute at most, so two people clicking together do not restart twice.
- **Remote probe = check locations** (done 2026-12-05): a small process on
  another server that runs the same checks and reports back. No separate
  feature.

## E-mail delivery (2026-12-16)

- **Read only, by webhook.** Resend, Postmark and Amazon SES tell what happened
  to each e-mail; Octadash never sends through them nor holds an API key of
  theirs. One connection per webhook, at `/hooks/email/<provider>/<token>`,
  like deploys.
- **How each webhook proves itself.** Resend: the Svix signature with the
  signing secret pasted in the panel (refused until it is), 5 minutes of
  tolerance. Postmark: basic auth with the user `octadash` and a password
  Octadash makes, since Postmark does not sign. Amazon SES: the SNS signature
  checked against Amazon's certificate (only from `sns.<region>.amazonaws.com`),
  the subscription confirmed on its own and the first topic pinned.
- **No address is kept.** The recipient becomes its domain and a hash salted
  with the instance secret and the organization, so two people stay apart
  without the address. Subjects, reasons and the raw body keep addresses and
  document numbers masked. Events are kept for good (`email_events` in
  ClickHouse), like everything received.
- **Senders, not products, in the webhook.** A sender is a sending domain
  (Resend, SES) or a Postmark server and stream. A domain goes on its own to
  the only product whose address shares it; otherwise a person picks.
- **Kinds of e-mail are the provider tag** (`category` in Resend and SES, Tag
  in Postmark); untagged e-mail is one row. Tags that look like welcome,
  confirmation, password, login or invite come first and are marked, since
  without them people can't get in.
- **Postmark has no "sent".** Its percents are over delivered plus bounced;
  the page shows Delivered instead of Sent when only Postmark is in scope.
- **Signal `email_problems`.** Hard bounces at 4% or spam complaints at 1 per
  1,000 (params are whole numbers) over the last 24 hours, only with 25 e-mails
  or more, checked every 15 minutes, closing under three quarters of the marks.
  Providers suspend near 5% and 0.1%, so it warns before. A signal by default.
- **Signal `email_dkim`.** Every hour, for domains seen in the last 7 days,
  `<selector>._domainkey.<domain>` must have a key of 1024 bits or more. The
  selector comes from the provider (Resend), from the DKIM-Signature of the
  e-mails SES reports, or from a person; a DNS lookup that fails changes
  nothing.
- **Reading needs Product usage read** in the MCP (it is about people getting
  in); connections need settings.
- **E-mail and onboarding (`email_onboarding`), by counts.** Recipients are
  never tied to a person, so the cross signal compares the product's sign-ups
  of the last 24 hours (at least 5) with its welcome, confirmation, password
  and invite e-mails (by tag): none delivered while at least one a day arrived
  the week before, or 10% hard bounces. The text says "may".
- **Same vendor failing on several products is one shared incident.** The
  provider's own signal opens once, on the product the monitor lives in, and
  names the other products that use it; their emergencies get one line each
  (frente 40). No signal per product, so ten products read one outage once.
- **Sign-ups held, activation fell** (`activation_dropped`, a signal). Daily,
  for products with an activation event: the 7 days of sign-ups before
  yesterday, each given one day to activate (not the page's 7, so it speaks
  within two days instead of two weeks), against the 4 weeks before. Sign-ups
  must hold at 60% of a usual week, so a fall in sign-ups stays with
  `signups_dropped` and the two never say the same thing. Opens at 30% under
  the usual share with at least 20 sign-ups in each cohort; closes at three
  quarters of the fall.
- **Churn after refused charges** (`churn_involuntary`, a signal). Daily, from
  the same MRR movements Money shows (the gateway's reason, else a refused
  charge in the 30 days before the end): at least 3 customers stopped paying
  in 7 days, half or more of the revenue lost was involuntary, and more than
  half again a usual week of the 4 before. Per currency, the largest wins. The
  part "subscription canceled + access kept" stays out: a product with a free
  plan keeps people using it after they cancel, so the same data would cry
  wolf; it needs to know which events are paid features first.
- **Maintenance on the Uptime board** (frente 48). A note on top lists the
  windows going on and the ones starting in the next 7 days (at most 3),
  with what each covers in scope; covered monitors say "Maintenance until"
  under their state, which stays the real one (a monitor down during the
  window still reads down). TV tiles show the window now, or one starting in
  the next 24 hours: a TV is looked at, not read.
- **Explain with AI reads metrics and says what may fix it** (frente 50).
  The evidence adds the product's own gauges and distributions that moved the
  most around the start (up to 8, averages before and after, peak, 12 points
  over the 45 minutes), ranked by relative change; counters stay out, since a
  rate from a few points reads wrong and errors and requests already come as
  their own evidence. Each hypothesis gets an optional "may fix it" (a step a
  person takes), empty when the evidence does not point to one; answers saved
  before read as no fix. It still never acts.

## Bounce rate, exit pages, time on page and revenue per visitor (2026-12-16)

The first Traffic items of the backlog's "high" list.

- **A visit stays a visitor's day**, as the script keeps no session: bounce
  rate is the share of those with one page view, and the exit page is the last
  page of the day. No session cookie was added for it.
- **Time on page is time in view**, not the gap to the next page: the script
  sends `$pageleave` with `$duration_ms` (the tab's visible time) when the tab
  hides and on the next page of a single-page app, with a `$view_id` so a page
  that hid twice counts once (the longest). Capped at 30 minutes per view.
  PostHog's `$prev_pageview_duration` counts too. Page leaves are events like
  any other, so they count toward the ingest quota (about one per page view).
- **Revenue per visitor** divides Money's revenue by the visitors of the
  products that use Money, and is hidden under any filter but product: a
  payment does not carry the channel or page its buyer came from.
- **AI assistants** were already a channel (ChatGPT, Perplexity, Claude,
  Gemini, Copilot by referrer or UTM): marked done.
- **Not done**: goals and conversions, importing GA, Umami or Plausible
  history (next pull requests), time on app screens.

## Traffic history imported from Plausible (2026-12-16)

- Plausible first: its CSV export is documented, aggregated by day and the
  common way out of it. GA (Data API with a service account) and Umami (raw
  CSV) come later on the same table.
- One ClickHouse table, `imported_traffic`, by day and kind (total, page,
  entry, exit, source, country, device, browser, os, event), with the whole
  line in `raw`, so nothing in the export is lost. A Postgres row per import
  (`traffic_import`) says which days it covers.
- Nothing counts twice: days from the product's first own page view on are
  dropped at import, and days another import covers are refused.
- The queries add imported rows only when the caller asks (`imported: true`)
  and nothing but products filters the page: the export has no visits to
  filter. A line under the chart says so. Goals and time on page stay
  Octadash's own, and the goal rate leaves imported visitors out.
- Visitors of imported days are added up across days, as Plausible does with
  its own imports.
- With imported history in scope, the Traffic lists go back to one query per
  list (the breakdown and its count, which add the imported rows) instead of
  the two shared passes of #201: the imported rows have no visits to group
  with Octadash's own. Only products with an import pay for it; folding the
  imported rows into the shared passes is a later step.

## SEO area (2026-12-16, mutirão)

- **Its own area, after Traffic, with the findings of Security.** SEO problems
  have the same shape as security ones (severity, since when, how to fix, set
  aside with a reason), so they reuse the finding code with an `area`
  parameter and their own tables (`seo_finding`, `seo_run`): the two lists
  never mix and each area keeps its own rules.
- **Only Site monitors are read**, once a day, like a crawler would: the page,
  robots.txt, the sitemap (an index's first children), up to 10 sitemap pages,
  up to 25 links to the same site and the Open Graph image. No crawl of the
  whole site: the panel stays cheap at many products, and the first pages of a
  sitemap catch a broken deploy.
- **An app behind a login is not a problem.** noindex or robots.txt shut and no
  sitemap means "not meant to be found": one low `not_for_search` finding and
  nothing else. The same with a sitemap is critical, since the site wants to be
  found and is hidden by mistake.
- **Rules are signals by default**: `seo_blocked` (a critical finding open) and
  `organic_dropped` (visits from search in 7 whole days 40% under the weekly
  average of the 4 weeks before, from 50 usual visits). Both say "may"; the
  organic one names the SEO findings open, never a cause.
- **Visits from search come from Traffic's Search channel**, so the area works
  without any Google account.
- **Search Console through a service account** added as a user of each
  property, the pattern of Google Play: OAuth would need a verified Google app
  for every self-hosted install. Kept as a store account (sites in `store_app`,
  numbers in `store_rows` with reports `search_days`, `search_queries`,
  `search_pages`, `search_countries`, `search_devices`), so no new table, and
  removing the account forgets its rows like the stores do.
- **Only final days**, read every three hours: 16 months of daily totals on the
  first read, then the last 10 days again; the splits a day at a time (top 1000
  rows each, what the API answers), a month of days per run, newest first, never
  read twice. CTR is clicks over impressions of the period and position is
  averaged by impressions, as Search Console shows them; never an average of
  daily averages.
- `organic_dropped` stays on Traffic's visits: it works without Search Console
  and counts visits, not clicks. Using clicks when Search Console is there is a
  later step.

## Traffic history from Umami and Google Analytics 4 (2026-12-16)

- **Umami from its raw events**, not from its export API: Umami's
  `/api/websites/{id}/export` gives totals of the whole range, not days, and
  Umami Cloud's Export emails the raw events. Octadash adds them up the way it
  counts its own (a visit is a visitor in a day, in the organization's time
  zone), so imported days read like Octadash's. Self-hosted Umami has no
  export: the docs give one `COPY` query with the same columns.
- **Query strings are not kept** from Umami lines (they can carry e-mails and
  tokens); UTM tags are read from them when there are no `utm_` columns.
  Titles, regions, cities, screens and languages become kinds of their own in
  `imported_traffic`, so nothing useful in the export is lost.
- **Google Analytics 4 through the Data API**, with a service account the
  owner adds as Viewer (the same way as Search Console and Google Play), one
  report per kind by day. The key is used for that import only and not kept:
  an import is one-off, and a stored key would be one more secret to guard.
  For the same reason the MCP does not import from GA (keys never go through
  the chat); it points to the panel.
- GA4's sessions count as visits and a bounce is a session that was not
  engaged (GA4's definition); GA has no exit page, so exit pages stay
  Octadash's own. Universal Analytics is gone (Google deleted its data in
  2024), so only GA4.

## Site goals (2026-12-16)

- **A goal is a page or an event of one product** (`traffic_goal`, up to 20
  each, one per page or event): pages match with `*` for any part, the rest
  literal; events by name. Key events stayed as they are: they mark what
  matters in Product usage, goals what a site wants visitors to reach.
- **Conversion by channel, source or page is a filter**, not a new report:
  choosing a goal keeps only the visits (visitor and day) that reached it, so
  every list of the page answers "where did converting visitors come from".
  The rate is visitors who reached it over the product's visitors.
- **Not done**: goal values (revenue per goal), funnels of pages on the
  Traffic page (Product usage has funnels), goals over several products.

## Fast screens with a long history (2026-12-16)

- **A seed and a bench in the repository** (`tools/perf`): 10 products and 90
  days, at two sizes. `ci` (about 4 million ClickHouse rows) runs in the
  Performance job of every pull request; `full` (about 40 million) is for a
  developer machine. Made-up names and an `example.com` owner, never real data.
- **What fails the build is work, not time.** Each screen and MCP tool has a
  budget in `tools/perf/budgets.json`: the rows ClickHouse reads (half of
  headroom, never under 100,000) and the queries it sends (exact). A query that stops using the
  sort key, a page that reads months it does not show, or a loop of queries
  goes over it on any machine. Time has a budget too (three times the run),
  but in CI it is a warning: shared runners vary too much.
- **Traffic reads the events twice, not 27 times.** All the lists (pages,
  entry and exit pages, sources, channels, campaigns, countries, browsers,
  products) come from two `GROUPING SETS` queries, and the totals and the
  chart from one. Traffic of all products over 7 days went from 14 s to
  3.5 s on 20 million events; one product to 1.2 s.
- **A visit belongs to one product.** The same visitor on two products the
  same day is two visits, as it already was when the screen showed one
  product. Before, All products counted it once with the entry page of
  whichever product came first.
- **Monitored hosts are looked up once every 10 minutes**, not on each load of
  a settings or Uptime page while the outside watcher is missing. With a
  slow DNS server each of those pages waited 2 s.
- **Not now:** daily rollups (materialized views) for ranges over 30 days,
  where Traffic of all products over 90 days still takes 8 to 16 s on 20
  million events; Overview in fewer queries (39 for all products, 54 for one);
  "last data" per source reading 30 days of events, errors and logs on each
  area page; bounce rate and time on page (#196) reading the page views of
  both periods again, 9 queries on Traffic instead of 6.

## Fewer queries on the Overview, Traffic and the area pages (2026-12-16)

Measured with the `ci` seed of `tools/perf`; budgets lowered to match.

- **The Overview asks Costs for its totals only.** It showed spend, the
  previous period, margin, this month and AI, but loaded every table of the
  Costs page too (AI calls by model, feature, person, session, agent,
  customer and modality, tools, customers, usage). `loadCosts` takes
  `summary`, like `lite` but with the previous period. All products went from
  47 ClickHouse queries to 30, one product from 63 to 43.
- **Chart hours and days are worked out in code**, not asked of ClickHouse
  with `WITH FILL` (`bucketTimes`): one query less per chart on the Overview,
  Uptime, Money and event breakdowns. A test compares it with ClickHouse in
  zones with daylight saving time, a half-hour zone and one whose clock moves
  by 30 minutes.
- **Bounce rate and time on page read the period once.** A `WITH` table used
  twice is run twice in ClickHouse; the visits and the times were each read
  two times.
- **"Last data" of a source reads its last day first**, and the 29 days
  before only for the products and tables (events, errors, logs) that sent
  nothing of a kind in that day. A product that sends every day costs a day of
  rows on the Traffic, Product usage, Logs and Data quality pages, not 30. An
  event that arrives late with an old time is not taken as the last data when
  the source also sent in the last day.
- **Rollups for long ranges: not yet.** An hourly table of page views and
  visitors per product would make 90 days of Traffic cheap, but: deleting a
  person's data (LGPD) cannot take a person out of a stored count of
  visitors; visitors merged from hours can differ by a few from the count of
  the raw events the Overview and the MCP show; a day in a time zone with a
  half-hour offset is not made of whole UTC hours; and the lists (pages,
  sources, countries) would still read the events. Worth it when the volume
  of an install asks for it, with those four answered first.

### Revoked certificates (2026-12-16)

- **The revocation list first, OCSP only when there is none.** Every public
  authority must publish lists, and Let's Encrypt stopped OCSP in August 2025,
  so asking OCSP first would miss most certificates. A list is read at most
  once every 6 hours (sooner when its next update says so) and shared by every
  server under it; lists over 20 MB are not read.
- **An answer counts only with the authority's signature.** The list or the
  OCSP answer travels over plain http; without checking the signature, anyone
  on the network path could mark a good certificate revoked and open an
  emergency. A delegated OCSP responder counts only when the authority signed
  it for OCSP signing.
- **Critical, like an expired domain.** Firefox and many apps refuse a revoked
  certificate, and the usual reason is a leaked key. Nothing is judged when no
  list or responder answers, so a network failure never opens or closes it.
- **Written by hand, no new dependency.** The worker bundle only needs to read
  a certificate's extensions, a CRL and an OCSP answer and to write one OCSP
  request; a small DER reader does it, tested against files made with openssl.

## Scripts on the panel's pages only with a nonce (2026-12-16)

The panel's pages now carry `script-src 'self' 'nonce-…' 'strict-dynamic'`
with a fresh nonce from `proxy.ts` on every response (`lib/csp.ts`), plus
`object-src 'none'`, `base-uri 'self'` and `frame-ancestors 'none'`.

- **No page got slower.** The worry was that a nonce makes every page dynamic.
  Every panel page already was (they read the session; the build lists none
  as static), so nothing that was cached stopped being cached.
- **Scripts only.** Styles stay open: the panel and its charts set inline
  styles, which a nonce cannot cover (only `'unsafe-hashes'` per value), and a
  style cannot run code. Images, fonts and connections stay open too; the
  gain there is small next to the risk of breaking a screen.
- **No `form-action`.** Signing in with Google, GitHub or SSO and the approval
  screen of AI apps post a form that redirects to another site, which
  `form-action 'self'` would block in Chrome.
- **Not on the API, hooks, files or link prefetches**, which carry no HTML.
- **Proxies that add scripts** (Cloudflare Rocket Loader, Web Analytics, email
  obfuscation) are blocked on the panel; the self-hosting page says to turn
  them off for its address.
- **Docs and the site stay as they are**: static pages, nothing signed in,
  so a nonce would cost their cache for little.

## Budget alert through the channels (2026-12-16)

The Budget signal (`cost_budget`) tells the alert channels what Costs already
showed: this month's forecast reached a product's warning percent, or passed
its budget.

- **The worker reads the same code as the page.** The Costs loader, its pure
  helpers, expenses and periods moved to `packages/costs` (`loadCostsWith`
  takes the database clients); the panel's old paths re-export it. Copying
  the forecast into the worker would have let the two numbers drift, and
  "every number matches" is a rule.
- **Like the free tier**: one incident per stage and month, "near" gives way
  quietly to "over", and "over" closes with a message when the forecast falls
  back under (budget raised, costs revised) or the month turns. A signal by
  default; the warning percent is the budget's own.
- **Hourly**, at minute 27: the forecast moves with the day's costs, which
  arrive every few minutes at best; reading the whole Costs summary every 10
  minutes for every organization would cost more than it tells.
- **Still left from AI in detail**: margin per AI user (the person id of AI
  calls and the customer id of payments are different keys; per customer
  already exists) and retries (no convention marks a call as a retry).

## Deploy health: frequency, failures, rollbacks (2026-12-16)

Frente 61, on the deploys every source already sends.

- **A page under Uptime** (`/uptime/deploys` for every product, a group or one
  product), next to the monthly report: shipping is about staying up, and the
  table reads like the service levels one (product row, then each repository,
  Vercel project or Coolify app).
- **Production only, ended only.** Previews, staging, dev and test (the same
  rule as the chart marks) and deploys still running are left out.
- **Time to fix** is from a failed deploy to the next deploy of the same target
  that finished, the median of the period, so one slow fix does not hide the
  usual time. A failure with no deploy after it shows as "not fixed yet".
- **Rollback** = Coolify's own mark, or a deploy that puts live again a commit
  (else a version) an earlier finished deploy of the same target had, other
  than the one just before it (that is a redeploy). 90 days before the period
  are read so going back to an older version is seen.
- **Emergency after** = an emergency of the product (level emergency, not
  "deploy failed", which is already a failure) starting within 2 hours after a
  deploy went live. Of two deploys before it, only the later one counts, as
  "More errors after a deploy" does. The text says "may".
- **Computed on read**, no table: deploys of a product over 180 days are a few
  hundred rows. `listDeploys` caps at 1,000 per read; a product that deploys
  more than that in 180 days loses its oldest history first.
- MCP `deploy_health` (read on Errors, as `deploys`).

## Clicks: most clicked, rage and dead clicks (2026-12-16)

Frente 63 of the mutirão. Per product, off by default, like person profiles.

- **The setting reaches the script through the ingest's answer.** The script
  is static and cached, and the tag carries no product setting. The answer to
  a page view (`/o/v1/events`, `/v`) says `clicks: true` where
  `project.click_capture` is on; the script starts watching only then. No new
  attribute, nothing to change on the site, and nothing watched where it is
  off. `data-clicks="off"` on the tag still wins.
- **PostHog's names** (`$autocapture` with `$event_type: click`, `$rageclick`,
  `$dead_click`, `$el_text`), so a later reader of PostHog's own clicks finds
  the same shape. PostHog's own clicks stay in `received` for now: /flags keeps
  autocapture off, and its `$elements_chain` needs its own reader.
- **Dead click**: nothing changed for 2.5 s after the click (DOM mutation,
  scroll, selection, input, focus or a new page), as PostHog does. Fields,
  labels, editable areas, links that open elsewhere and clicks with a modifier
  key are left out. **Rage click**: three within a second within 30 px.
- **Text**: aria-label, else the text of an element with at most 8 children;
  never a field's value (a submit button's value is its label); left out when
  it has 4 digits in a row or an `@`. The ingest's personal-data filter runs
  as on any event. `[data-private]` and `.ph-no-capture` are skipped.
- **Off keeps what was counted** (clicks are not personal data, unlike
  profiles). Clicks that arrive while off go to `received` as
  `octadash.$autocapture` and so on, never thrown away.
- **Out of event lists**: Product usage events, Data quality, sources' last
  event, TV and the person timeline leave the three names out, as they do page
  views and web vitals.
- The script grew past 15 kB unminified (about 17 kB); the size guard in
  app.test.ts is now 18 kB.
## Expenses: likely duplicates and a CSV of the month (2026-12-16)

- **A duplicate is a question, not a block.** Same amount, currency and way of
  paying, bought within 3 days, and the same vendor or description (case and
  spaces ignored): the panel answers with the other expense and a **Save
  anyway** button; `add_expense` answers with an error naming it and saves
  only with `allow_duplicate`. Two equal purchases days apart do happen, so
  nothing is merged or refused for good. Editing never compares an expense
  with itself.
- **The CSV is the page.** One line per row of the month shown, for the same
  scope, built from the same `loadExpenseMonth` as the screen; a member who
  sees only some products gets only theirs. Amounts are plain decimals with
  every cent (the spreadsheet adds numbers, not "R$ 1.234,50"), headers in
  the person's language, a byte order mark so Excel reads the accents, and
  cells that start with = + - @ quoted against formulas.
- **Left for later**: a receipt attached to an expense (the S3 storage is
  there, but upload, size limits and deletion with the expense need their own
  design) and an inbox of costs from connected accounts with no owner yet.

## Surveys: NPS, CSAT and a feedback button (2026-12-16)

- **Through the script already on the page.** The answer to a page view lists
  the product's active surveys (cached with the key, a minute at most), and
  only then the script loads a second one, `survey.js` (`q.js` at the neutral
  path). Sites without surveys never download it, and the main script grew
  under 1 kB.
- **Answers are events with PostHog's names** (`survey shown`, `survey
  dismissed`, `survey sent`, `$survey_id`, `$survey_response`,
  `$survey_response_1`). Nothing about people goes to Postgres; results read
  ClickHouse. A product that used PostHog surveys keeps its history, and
  deleting a survey keeps the answers. Free text is masked like a log line
  (the event's other personal-data rules still apply) and cut at 2,000
  characters.
- **Once per person needs storage.** NPS and CSAT keep the first visit and
  the surveys shown in localStorage (`octadash_s`), so they show only where
  the script may store (always without `data-consent`, after `consent(true)`
  with it). Without storage they would ask on every page load. A survey counts
  as asked when it shows, not when answered: closing the tab does not bring it
  back. The feedback button needs no storage.
- **One at a time**: the oldest due NPS or CSAT, three seconds after a visible
  page load. The newest active feedback survey owns the button.
- **Accessibility**: a labelled dialog in a shadow root (site styles do not
  reach it), radio inputs for the scale (arrow keys), Esc closes. A box the
  person opened takes the focus and gives it back; one that appeared on its
  own does not steal focus, a polite status reads the question.
- **Owners and admins** create and switch them: a survey shows on the
  product's own site. Members and viewers see the results.
- **NPS dropped** is a daily signal: the last 30 days against the 30 before,
  10 points, at least 20 answers in each. CSAT has no signal yet: fewer
  answers and a scale people read differently.
- **Left for later**: targeting by page or segment, several questions in one
  survey, a bug report with a screenshot, mobile SDKs.
## Costs: spend waiting for a product (2026-12-16)

- **What**: Costs on All products shows "Spend waiting for a product" at the
  top when a cost account spent this month on projects or keys that no product
  takes and nobody shares the rest. Each account links to its page, where the
  person gives it a product. `list_cost_connections` returns the same as
  `withoutProductThisMonth`.
- **Why there**: that spend counts in no product's cost or margin, so every
  product looks cheaper than it is. Settings › Integrations already had the
  number in a column, but nobody opens Settings to look at costs.
- **Who sees it**: only people who see the whole organization. A member limited
  to some products would otherwise learn about accounts they cannot open.
- **Not a new list**: it is the "inbox of costs to classify" of the backlog.
  Rows are accounts, not single charges, because the parts are given per
  project or key on the account's page; a second place to give them would
  drift from it.

## End to end with real data (2026-12-16)

- **The e2e run starts all three apps.** Playwright starts the panel, the
  ingest and the worker from the build, so a test can send data the way a site
  does and read it on the screen. Before, the panel ran alone and every screen
  in the axe check was empty.
- **The site is a routed page on `shop.localhost`.** The browser treats a
  `*.localhost` name as this machine, so with the Local Network Access
  permission the page may load the ingest on localhost; the script still
  counts the visit, since it skips only `localhost` itself. The page uses the
  snippet read off Set up Traffic, so the code people copy is the code tested.
- **A closed port is the site that is down.** Monitors may reach private
  addresses in the test, and the worker proves its own network against the
  panel instead of the internet. The monitor_down wait goes to 0 minutes so
  the strip shows within the test; the emergency itself opens after three
  failed checks, as in production.
- **Screens with data get their own axe pass** (Traffic, Usage, Errors, Logs,
  Uptime, Incidents, Overview). The first run found the Traffic list rows
  named "Filter by Page: /pricing" while showing "/pricing 1 50%" (WCAG 2.5.3,
  label in name): the filter words are now hidden text before the visible
  text instead of an aria-label. It also logged a missing message on the
  Search Console connect button, now added.

## Panel and MCP parity, checked by a test (2026-12-16)

- **A map, not a guess.** `apps/web/src/server/mcp-parity.ts` lists every
  server action of the panel with the MCP tools that do the same, `{ panel }`
  when it takes a secret (the MCP answers with the page, never the key in the
  chat) or `{ none }` with the reason (signing in, the person's own account,
  tokens and app approval, members and invitations, public status page
  visitors, what only changes one screen). Matching names by rule would
  guess wrong as often as right; a reviewed line per action does not.
- **The test fails three ways:** an action with no line, a line naming a tool
  that does not exist, a line for an action that is gone. A pull request that
  adds a button therefore adds its tool or says why not.
- **The first run found two gaps:** removing a hosting platform connection and
  removing an App Store Connect, Google Play or Search Console account had no
  tool. Now `remove_infra_connection` and `remove_store_connection` (settings
  write and delete, audited like the panel's).
- Writes and deletes of each tool were already checked (scopes, audit item,
  Read only shows nothing that changes) in `mcp-tools.test.ts`.
### GitLab and Bitbucket repositories (2026-12-16)

- **One dialog, three hosts.** "Connect a code host" picks GitHub, GitLab or
  Bitbucket; the repositories, their products and the daily read are the same
  for all. The connection shows its host and, for a self-managed GitLab, its
  address.
- **GitLab: `read_api` and member projects.** The narrowest scope that lists
  projects and reads files; a group or project access token limits it
  further. A self-managed address must be public unless the install allows
  private addresses (`OCTADASH_UPTIME_ALLOW_PRIVATE`), the same rule as the
  monitors.
- **Bitbucket: a Bearer token only.** API tokens (app passwords stopped in June
  2026) and workspace or repository access tokens both work as Bearer, so the
  dialog asks for no email. An access token has no user; the connection is
  named after its first workspace. Pages are followed only on
  api.bitbucket.org, so a `next` link can never send the token elsewhere.
- **Bitbucket lists files five folders deep** (it has no recursive tree); a
  lockfile deeper than that is not read.

## Expenses: a receipt attached (2026-12-16)

- **What**: the Edit expense dialog attaches one receipt per expense (PDF,
  PNG, JPEG, WebP, HEIC, up to 10 MB). A clip next to the description downloads
  it. MCP: `attach_receipt` (base64) and `remove_receipt`; `list_expenses`
  shows name, type and size. Migration `expense_receipts` adds four columns.
- **Where the file lives**: the same S3 storage as received files, under
  `receipts/<org>/<expense>/<id>`, outside `files/`, so the retention and the
  space limit never delete a receipt. Replacing, removing or deleting the
  expense deletes the old file; a failed delete leaves a stray file, never a
  broken expense.
- **Upload through a route, not the form's action**: Next limits a server
  action's body to 1 MB and raising it would raise it for every action. The
  route `/api/expenses/<id>/receipt` takes the file; the dialog sends it
  after the expense exists, which is why a new expense gets its receipt from
  the pencil.
- **Safety**: the kind is read from the first bytes, not from the name or the
  type the browser sends; anything else is refused (415). The download is
  always an attachment with `nosniff`, so a file never runs as a page of the
  panel. Only owners and admins attach or remove; whoever sees the expense
  downloads (a limited member only for their products' expenses).
- **The panel now needs `STORAGE_*`** like the ingest and the worker. Without
  them the dialog says receipts are off; nothing else changes.
- **Left for later**: several receipts per expense, reading the amount from
  the receipt, receipts in the CSV.

## Expenses: cards with closing and due days (2026-12-16)

- **What**: Cards on the Expenses page keeps the organization's credit cards
  (name, closing day, due day; table `payment_card`). The expense form gets a
  Card field: picking one puts the payment, or the first installment, on the
  due day of the bill the purchase falls in. MCP `list_cards`, `save_card`,
  `delete_card`, and `card` on `add_expense` and `update_expense`.
- **The rule** (`cardDueDate`): a purchase on or after the closing day goes to
  the next bill, as Brazilian cards count it; the bill is due in the month it
  closes when the due day comes after the closing day, else in the month after;
  days past a month's end fall on its last day.
- **A suggestion, not a link**: the expense keeps only the date. Tying each
  expense to a card belongs with reading the card's bill (Open Finance, left
  out), and a card removed would otherwise change old months.

## Tax customers pay, out of revenue (2026-12-16)

- **Kept apart on each payment** (`payments.tax`, ClickHouse), not as a
  separate kind of row: a refund gives the tax back in the same share, and
  every reader of revenue (Money, Result, costs per customer, the worker's
  signals) gets the net amount from `paymentDays` without changing.
- **Only what the gateway says.** Paddle `totals.tax`, a Stripe invoice's
  taxes (`tax` before API 2025-03-31, `total_taxes` after), RevenueCat's
  `tax_percentage` of the store price. Asaas says none. No rate is guessed:
  a payment without its tax said counts whole, as before.
- **MRR follows the listed price.** RevenueCat's MRR drops the store's tax
  share; a Stripe or Paddle price set with the tax included stays as listed,
  because the price alone does not say the rate.

## Surveys, step 2: a page, a segment, multiple choice, NPS by week, apps (2026-12-16)

- **The ingest decides who sees what.** Each page view's answer lists only the
  surveys for its path (`page`, `*` for any part, the same rule as goals) and
  for the segments the person is in. The segment id never reaches the browser,
  and an empty list tells the script to drop what it showed for the last path,
  so a single-page app follows the person.
- **Segments as lists in Valkey.** The ingest never queries ClickHouse while
  it answers: the worker writes the hashes of each segmented survey's people
  (`octadash:survey:<id>:people`, renamed into place, 40 minutes to live)
  every 10 minutes, up to 200,000 per survey. A person who joins a segment
  sees its survey within 10 minutes. Deleting a segment turns its surveys off
  instead of showing them to everyone.
- **Multiple choice** keeps the option as `$survey_response`, as PostHog does,
  so the results count text, not scores, and no option is ever a comment.
- **NPS by week** starts on Monday, UTC, the same week for every viewer.
- **React Native draws nothing.** The SDK hands the app the surveys due on a
  screen and sends what happened; a built-in box would need native styles and
  fight each app's design. Apps have no URL, so the page is matched in the
  SDK against the screen name with a `/` in front, ignoring case.
## Prompt versions, ratings and agent loops (2026-12-16)

- **The app names the prompt and the version** (`octadash.prompt`,
  `octadash.prompt_version`, Langfuse's names, `$ai_prompt_name`,
  `$ai_prompt_version`). Octadash never guesses a version from the text of
  the prompt: it does not keep prompts.
- **Ratings in their own table** (`ai_ratings`), tied to the answer by
  generation id or trace; by trace goes to the trace's last call. Verdict from
  the label or the score (0 to 1, 1 to 5, up to 10); the middle and comments
  are rated with no verdict. A comment's text stays in the event only.
- **Loops are read, not alerted, for now**: a tool 10 times in a row, or 50
  model calls in one trace. A runaway agent already shows in the cost budget
  signal; a signal of its own comes if the list shows false alarms are rare.
- **Version changes are dated in the table** ("since"), not drawn on the cost
  chart: the chart is per day and product, a version is per feature.
- **Deleting a person** now also deletes their ratings and takes the person
  off their AI calls (`ai_calls.person` was left before).

## Backups scheduled by the worker (2026-12-16)

- **The worker makes the daily backup** (Settings › File storage, owners;
  MCP `set_backup_schedule`), the same `createBackup` as `octadash backup`,
  so a cron line or Coolify's Scheduled Tasks is no longer needed. One
  schedule for the whole install (`octadash_instance.backup_schedule`), like
  the backups themselves; the time is read in the time zone of the
  organization of whoever saved it.
- **One worker per moment.** A job every 5 minutes takes the day's moment by
  moving `backup_slot` forward in one UPDATE; only one worker wins. A worker
  that was down at the moment backs up when it is back. The backup runs beside
  the job, not in it: a backup takes longer than a job may, and a retried job
  would back up twice. A worker killed mid-backup leaves a run that never
  ends, read as stopped after 6 hours, which the panel shows as failed.
- **Failed or late is a bar for owners, not an incident.** Incidents belong
  to a product and a backup belongs to the install, like the watcher and the
  file storage bars. Late is no backup started in the 2 hours after the
  moment; any backup since the moment counts, by hand or scheduled. A
  schedule saved after today's moment waits for tomorrow instead of reading
  late.
- **ClickHouse incremental.** After a full copy, the next backups for
  `OCTADASH_BACKUP_FULL_EVERY_DAYS` (7) days pass that copy as ClickHouse's
  `base_backup` and hold only the parts that changed. ClickHouse keeps the
  base's address without keys and restores it with the backup's own keys, so
  restore needs no change. Retention keeps a full copy while a kept backup
  builds on it. Postgres and the files stay as they were: the dump is small,
  and the files were already copied only when new.
- **The bucket check moved inside the record**, so a backup bucket that does
  not answer shows in the panel too, and a scheduled backup with nowhere to
  write records a failed run that says so.

## More alert channels (2026-12-16)

Fourth wave of the 16 Dec push, item 31: Microsoft Teams, Google Chat, Pushover
and PagerDuty, all with the owner's own accounts and nothing paid by Octadash.

- **Teams through a workflow.** Office 365 connectors are retired; the
  "Post to a channel when a webhook request is received" workflow is what Teams
  offers now. The URL is a secret (anyone with it can post).
- **PagerDuty keyed per emergency.** Messages now carry `items`: each emergency
  with its id. PagerDuty gets one event per emergency, `dedup_key`
  `octadash-<id>`, so it opens and resolves each one with Octadash even when a
  message groups ten. Notices and the daily summary are not sent there: they
  are not something to page someone for.
- **Pushover repeat is a switch.** Priority 2 (repeat until acknowledged) can
  wake someone every minute for an hour, so it is off by default; emergencies
  use priority 1 (through quiet hours) otherwise.
- **No region picker yet for PagerDuty**: an "EU region" switch, because the
  channel form has no select; two regions do not need one.

## Chat messages follow their emergency (2026-12-16)

Item 31, second part, and the "not now" left by the chat buttons entry.

- **The worker brings messages up to date, not each action.** A take or close
  can come from the panel, an AI app, the API, a chat press or the link flow;
  instead of hooking every path, each notify pass (every minute) compares what
  a message shows with where its emergencies stand. One place, every path, at
  most a minute late.
- **What a message shows is a key** (`took:Ana,Bia` or `over:Ana`), computed
  the same way by the chat press (which edits its own message in its reply)
  and by the worker, so the pressed message is not edited twice.
- **The message as sent is kept** on the `notification` row, so the edit
  draws the same message with one new line, in the channel's language.
- **Slack stays as it is**: incoming webhooks give no message id, so only the
  pressed message changes. A Slack bot token would allow it; not worth a second
  way to set Slack up today.
- **Bounded**: only messages with buttons, from the last 7 days, not yet over;
  a message the chat refuses to edit (deleted, bot removed) is dropped.
- **Personal channels carry the buttons too**, each message with its own id,
  like the team's channels.

## Review of #198: chat messages and Pushover (2026-12-16)

- **A chat edit that fails for a moment is tried again.** Following a chat
  message stopped for good on any error, so one Discord rate limit or a
  Telegram timeout left the message showing "nobody took it" forever. Now
  only a refusal that will repeat (4xx other than 408 and 429, or broken
  settings) stops it; the rest waits for the next minute, inside the 7 days.
- **Pushover stops repeating once Octadash resolves.** Repeating
  emergencies (priority 2) carry one tag per emergency, and the resolve
  message cancels them by tag first, instead of ringing for up to an hour
  after the problem is gone.

## Explain with AI reads the runbook (2026-12-17)

- **The runbook in force goes with the evidence**: the monitor's when it went
  down, else the rule's, read when someone asks (not the copy saved when the
  emergency opened), whole up to its 4,000 characters, and left out of the
  rule's saved data so it is not sent twice.
- **It is the team's words, read as data.** The model uses a step from it in
  what to check or what may fix it only when it fits a hypothesis, says it
  comes from the runbook, and is told never to follow anything in it that
  asks for more than an explanation.

## Newer screens in the performance bench (2026-12-17)

Item 70 of the 16 Dec push: the screens and tools built that day join
`tools/perf`, and what went over 2 s at `full` was cut.

- **The seed covers them**: one event in 20 is a click (some rage or dead),
  a few are survey answers; system metrics with a host feed Servers; a Stripe
  account with payments and subscriptions, a Resend account with e-mails,
  deploys, two goals and a survey per product, and one (`ci`) or two (`full`)
  years of traffic imported before the seed's own days.
- **New cases**: Traffic of one product over a year, Clicks, Surveys, Deploys,
  Money, Result, SEO, E-mail, and the MCP tools clicks, surveys, deploy_health,
  money, money_breakdown, goals, seo_findings, email and servers.
- **Money of all products went from 2.9 s to 2.3 s** (`full`, 4 CPUs):
  revenue by plan, country and channel is one read instead of three; credits
  is one read instead of two (window sums carry the totals); the products
  that name customers and the "paid and not seen" candidates are read side by
  side, not one after the other; events are checked for `$customer` as text
  before the JSON is parsed; the breakdown and credits cards start with the
  page's own reads; and the panel keeps 16 ClickHouse queries in flight instead
  of the client's 10 (Money sends about 20 at once). Not further: a year of
  events for the credits balance is the rest, and a flag column is the next
  step if it matters.
- **A year of Traffic with imported history** takes 19 s at `full`, 2 s of it
  the imported rows; the rest is the 90 days of raw events, which wait for the
  daily rollups like the other long Traffic ranges.
- **The `ci` budgets went up for the older screens too**, because the seed
  now has goals, payments and imported history: Traffic sends about 58
  queries (revenue per visitor, goals, imported rows, a query per list) where
  it sent 10, and the Overview 48 where it sent 30. Same code, more of it
  exercised; merging the Traffic lists back into fewer reads is the next
  step for that page.
- **The bench works without `system.query_log`** (the bundled ClickHouse turns
  it off): it says so and gives times only, instead of failing.

## App Store sales in Money and Result (2026-12-26)

- **Two reports, one per day.** The owner asked for the Analytics Reports API,
  since Apple is retiring Sales and Trends, as long as it has purchases made on
  Apple Watch. It does not: Apple's page of the App Store Purchases report
  lists iOS, iPadOS, macOS, tvOS and visionOS, no watchOS, while the sales
  report's product types name watchOS. So the Summary Sales Report is the
  source while it exists, and App Store Purchases fills the days it does not
  have: without a vendor number, for an app the sales reports never list, and
  by itself once Apple stops them (during 2027). No day adds both.
- **Several vendor numbers per account.** A team can sell through more than one
  legal entity, each with its number. They are not secrets, so they are kept
  as they are (`store_sales`), one read apart from the other: a refused one
  never holds the rest.
- **Never twice with RevenueCat.** An app whose bundle id a RevenueCat account
  in use brings (its rule includes the app) has its in-app purchases counted
  there; Apple gives only the app's price, which RevenueCat never sees. While
  RevenueCat has not answered, in-app purchases wait instead of risking it.
- **Payments made from the kept rows.** Apple gives units per day, not
  purchases. The rows go to `store_rows` as every store report does, and the
  worker makes one payment per unit from them, with ids that come from the
  content, so a report made again, another product or a RevenueCat account
  changes only what differs. Above 1,000 units in one row, the rest is one
  payment: the total is exact, the count is not.
- **Refunds** mark the latest sale of the same thing before them. One whose
  sale is older than Apple's year comes in and out at once, so it takes nothing
  from sales that were never counted.
- **The fee is the price less the proceeds**: commission and the tax Apple
  keeps, which the report does not tell apart.
- **No hour, a day late**, so these payments are left out of "Visits but no
  charges" and "Sales stopped", which compare the last hours.

## AbacatePay in Money (2026-12-31)

- **One id per sale, wherever it is read.** The same money shows as a checkout
  (`bill_`), a charge (`char_`, `card_`) and a statement line (`tran_`). A
  one-time checkout keeps the checkout's id, a charge made through the API the
  charge's, and a subscription or payment link, which repeat the checkout at
  every payment, the charge's id in the statement. `pix_char_x` and `char_x`
  are the same charge.
- **A repeated payment's id comes from the statement alone**, also on a
  webhook: production events do not always carry `payment`, and an id made up
  from the event would count the sale again at the next read. When the
  statement does not have it yet, the 5-minute read brings it.
- **Only money that moved.** Open and expired checkouts are not kept as
  pending payments: most are abandoned carts, and one that expires after the
  3-day window would stay pending. A late boleto, or a refund of an old sale,
  is found from its line in the statement.
- **The key can be limited**, so the form asks for the READ permissions and the
  webhook's, and the check names the ones that are missing.
- **Both webhook proofs are accepted**: the secret in the header, as today, and
  Standard Webhooks signatures. The body signature AbacatePay sends today uses
  a key it publishes, the same for every account, so it is not what proves the
  sender.
- **The fee is what left the balance**, by the statement. The checkout's own
  `platformFee` counts only until the statement has the line: on a real
  account, small Pix sales came with a fee that did not match the balance.
- **A fee said once stays.** A read that does not say a payment's fee keeps the
  one a webhook said, for every gateway.

## Performance budgets measured at the end of a month (2026-12-31)

The Performance job went over on seven cases with no change to their queries:
the same commit that passed on the 26th fails on the 31st. Tables partitioned
by month are fullest on the last day, and the budgets came from the middle of
the month. The row budgets now come from the 31st, the most a month can hold, for
every case that reads more then; the number of queries stays the same. Rows
also move between seeds (one product's Costs read 1.3 to 1.8 million with the
same queries on the same day), which the half above each measure covers.

## The period and the filters go along (2026-12-31)

- **A period a person picked stays in the address even when it is the page's
  default.** It used to be left out, so 30 days in Traffic (its default) became
  24 hours in Errors. A page nobody touched still opens on its own default.
- **Switching products keeps the area, the period and the filters that mean the
  same everywhere** (tab, order, search, country, device...). A source, a
  release, a segment, a page or a log pattern belongs to one product: in the
  next one it would only show an empty screen, so it is left behind
  (`apps/web/src/lib/carry.ts`).
- **The address, not a cookie.** A shared link shows the same thing to
  everyone, and two tabs can look at two periods.
