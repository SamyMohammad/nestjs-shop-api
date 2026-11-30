# Stage 1 "build": dev dependencies, Prisma client generation, TypeScript -> dist/.
# Node can't run Nest's decorators from .ts files, so unlike P1 this project has a build step.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
COPY prisma ./prisma
COPY src ./src
# `prisma generate` (client into src/generated) and then `nest build`.
RUN npm run build

# Stage 2 "runtime": production dependencies and the compiled output only.
FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist

# The image ships a non-root `node` user (uid 1000).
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
