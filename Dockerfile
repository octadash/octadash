# syntax=docker/dockerfile:1.7
# One image, several roles: `web`, `ingest`, `worker`, `migrate` (see docker/entrypoint.sh).

FROM node:24-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
# The docs are their own app with their own image (apps/docs/Dockerfile).
RUN pnpm turbo run build --filter=!@octadash/docs

FROM node:24-bookworm-slim AS runtime
ARG OCTADASH_VERSION=0.0.0-dev
ARG OCTADASH_COMMIT=
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    OCTADASH_VERSION=$OCTADASH_VERSION \
    OCTADASH_COMMIT=$OCTADASH_COMMIT
WORKDIR /app

# pg_dump, pg_restore and psql for `octadash backup` and `octadash restore`, of
# the bundled Postgres's major version (Debian's own is older), from the
# PostgreSQL project's apt repository. ping and traceroute for ping monitors
# and the route shown on an emergency; they need no root (Docker lets
# containers open ICMP echo sockets, traceroute sends UDP).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
      https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 iputils-ping traceroute \
 && apt-get purge -y curl \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

# web: Next.js standalone server (brings its own minimal node_modules)
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./web
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./web/apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./web/apps/web/public
# ingest and worker: single-file bundles, no node_modules needed
COPY --from=build --chown=node:node /repo/apps/ingest/dist ./ingest
COPY --from=build --chown=node:node /repo/apps/worker/dist ./worker
COPY --from=build --chown=node:node /repo/apps/probe/dist ./probe
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/octadash
COPY --chmod=755 docker/health.js /usr/local/bin/octadash-health

USER node
EXPOSE 3000 4000
ENTRYPOINT ["octadash"]
CMD ["web"]
