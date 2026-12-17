# syntax=docker/dockerfile:1.7
# The public docs (docs.octadash.com): their own image, built from the
# repository root so they can read the shared packages. Static files on nginx.
#   docker build -f apps/docs/Dockerfile -t octadash-docs .

FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @octadash/docs...
# Optional: the Octadash that counts the docs' visits (its script address and
# source key). Left empty, the docs load no analytics script.
ARG OCTADASH_DOCS_SCRIPT=""
ARG OCTADASH_DOCS_KEY=""
RUN NEXT_PUBLIC_OCTADASH_SCRIPT="$OCTADASH_DOCS_SCRIPT" NEXT_PUBLIC_OCTADASH_KEY="$OCTADASH_DOCS_KEY" \
    pnpm --filter @octadash/docs build

FROM nginx:1.27-alpine
COPY apps/docs/nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/docs/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /repo/apps/docs/out /usr/share/nginx/html
# curl -fsSL https://docs.octadash.com/install.sh | sh
COPY scripts/install.sh /usr/share/nginx/html/install.sh
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
