# syntax=docker/dockerfile:1
#
# Reference images for the server side: api (also runs the worker), socket and
# migrate. NOT BUILT: written without a Docker daemon to try it on (see
# docker/README.md). Build from the repository root:
#
#   docker build -f docker/Dockerfile --target api    -t syncboard-api .
#   docker build -f docker/Dockerfile --target socket -t syncboard-socket .
#   docker build -f docker/Dockerfile --target migrate -t syncboard-migrate .
#
# The workspace packages are TypeScript source (no build step), so the services
# run under tsx, which is why the install keeps dev dependencies.

FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# The pnpm version is pinned by "packageManager" in package.json.
RUN corepack enable
WORKDIR /repo

# Everything the three images share: the workspace with the server-side
# packages installed. packages/db runs `prisma generate` as its postinstall.
FROM base AS workspace
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile \
      --filter "@workspace/api..." --filter "@workspace/socket..."

# The API. `node --import tsx src/worker.ts` runs the same image as a worker.
FROM workspace AS api
ENV NODE_ENV=production
USER node
WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["node", "--import", "tsx", "src/server.ts"]

FROM workspace AS socket
ENV NODE_ENV=production
USER node
WORKDIR /repo/apps/socket
EXPOSE 4001
CMD ["node", "--import", "tsx", "src/server.ts"]

# Applies the SQL migrations and exits. Needs DATABASE_URL.
FROM workspace AS migrate
USER node
WORKDIR /repo/packages/db
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]
