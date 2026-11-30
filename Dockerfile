# Stage "build": dev dependencies, Prisma client generation, TypeScript -> dist/.
# Node can't run Nest's decorators from .ts files, so this project has a build step.
# compose.yaml also uses this stage to run the migrations: the Prisma CLI is a dev dependency.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
COPY prisma ./prisma
COPY src ./src
# `prisma generate` (client into src/generated) and then `nest build`.
RUN npm run build

# Stage "deps": production dependencies only.
FROM node:26-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# `--omit=optional` too: the Prisma CLI and TypeScript are dev dependencies here *and* optional
# peers of @prisma/client, and npm keeps such packages (with everything below them) unless both
# kinds are omitted. The running app needs neither.
RUN npm ci --omit=dev --omit=optional

# Stage "runtime": Node, the production dependencies and the compiled output.
FROM node:26-slim
# Security fixes that Debian has published since the base image was built: the CI scan fails on a
# vulnerability that has a fix.
# The app only ever runs `node`. Without npm there is less to scan and less for an intruder to use.
# (The files stay in the base image's layer, so this does not make the download smaller.)
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# The image ships a non-root `node` user (uid 1000). The files above stay owned by root, so the
# app cannot change its own code.
USER node
EXPOSE 3001

# The commit being built, reported by GET /version. A build argument stays visible in the image,
# which is fine for a commit id and wrong for a secret. Declared late so that a new commit reuses
# the cached layers above.
ARG GIT_SHA=dev
ARG IMAGE_SOURCE=""
ENV GIT_SHA=$GIT_SHA
LABEL org.opencontainers.image.source=$IMAGE_SOURCE
LABEL org.opencontainers.image.revision=$GIT_SHA

# Node has fetch built in, so no curl is needed in the slim image.
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Exec form: node is PID 1 and receives SIGTERM itself (a shell form would swallow it).
STOPSIGNAL SIGTERM
CMD ["node", "--require", "./dist/tracing.js", "dist/main.js"]
