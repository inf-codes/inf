FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS base
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY apps/docs/package.json apps/docs/
COPY packages/ui/package.json packages/ui/
COPY packages/tsconfig/package.json packages/tsconfig/
RUN bun install --ignore-scripts --frozen-lockfile --filter web --filter docs

FROM deps AS build
ARG APP
COPY packages/ui/ packages/ui/
COPY packages/tsconfig/ packages/tsconfig/
COPY plugins-marketplace/marketplace.json plugins-marketplace/
COPY plugins-marketplace/official/*.json plugins-marketplace/official/
COPY apps/${APP}/ apps/${APP}/
ENV INF_CODES_STANDALONE=1
WORKDIR /src/apps/${APP}
RUN bun --bun next build

FROM base AS production
ARG APP
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /src/apps/${APP}/.next/standalone/ ./
COPY --from=build /src/apps/${APP}/.next/static/ ./apps/${APP}/.next/static/
WORKDIR /src/apps/${APP}
USER bun
EXPOSE 3000
CMD ["bun", "server.js"]
