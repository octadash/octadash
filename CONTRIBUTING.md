# Contributing to Octadash

Thanks for helping. A few rules keep the project easy to work on.

## Before you start

- For anything larger than a small fix, open an issue first so we agree on the
  approach.
- Read [docs/architecture.md](docs/architecture.md): it explains the
  architecture and the rules every module follows.
- Design for the whole product, build the smallest part. A change that works
  for one product, one alert or one user must also hold for twenty products,
  a team, every kind of emergency and several at once. Say in the pull request
  which of those cases you considered.

## Conventions

- Code, comments, commit messages and docs are in **English**. The UI is
  translated (English and Brazilian Portuguese): every user-facing string goes
  through `next-intl` messages in `apps/web/messages/`.
- TypeScript strict mode. No `any` without a comment explaining why.
- Every table with customer data has `org_id` and `project_id`.
- High-volume tables are partitioned by day; dashboards read rollups.
- Health endpoints never query a database.
- New alert channels and data sources are integrations in
  `packages/integrations`, never special cases in the app.
- Migrations are append-only: never edit a released one.
- **The docs are part of the product.** A change people see (a screen, a
  setting, an environment variable, an endpoint, an SDK, a snippet, an install
  step) updates its page in `apps/docs/content/docs` in the same pull request,
  in English (`page.mdx`) and Portuguese (`page.pt.mdx`). The code people paste
  lives in `packages/snippets`, so the panel and the docs never differ. The
  **Docs** check fails a pull request that changes visible code without a docs
  page; when nothing people see changed, write `Docs: none (why)` in the pull
  request text.

## Workflow

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test
```

Keep pull requests focused on one change and include tests for new behavior.
CI must pass before review.

### End to end

`tools/e2e` drives the built install in a browser with Playwright: first run,
products, a viewer limited to one product, an emergency opened by hand,
required two-step sign-in, data arriving (a site with the copied script sends
page views, an event and an error, a server sends an OpenTelemetry log, a
monitor finds a site down and the emergency strip shows it), an axe check
(WCAG 2.1 A and AA) on every main screen, empty and with data, and an access
sweep: every page of the panel, found from the app's folders, opened as a
member limited to one product and two areas (other products and areas answer
"not found") and as a viewer limited to one product (no page shows another
product, no page offers a button or link that changes something, such as New,
Add, Connect, Turn on). A new page is swept without touching the test; a
button a viewer may see but that matches those words goes through the role
checks first. It starts the panel, the ingest and the worker itself. CI runs
it on a database of its own after the build. Locally:

```bash
pnpm db:up
createdb octadash_e2e   # or: docker compose -f docker-compose.dev.yml exec postgres createdb -U octadash octadash_e2e
DATABASE_URL=postgres://…/octadash_e2e pnpm db:migrate
pnpm build
DATABASE_URL=postgres://…/octadash_e2e CLICKHOUSE_URL=http://…:8123/octadash \
  VALKEY_URL=redis://…:6379 OCTADASH_URL=http://localhost:3000 \
  OCTADASH_INGEST_URL=http://localhost:4000 \
  OCTADASH_SECRET=… pnpm --filter @octadash/e2e e2e
```

The first test expects an empty install, so drop and create the database
before each full run. Locally an app already listening on 3000, 4000 or 4100
is reused: stop it after a new build, or the test runs the old one. A screen added to the panel goes in the list of
`tests/04-accessibility.spec.ts`; a new flow people depend on gets its own file.

## License

By contributing you agree that your contribution is licensed under the
[AGPL-3.0](LICENSE).
