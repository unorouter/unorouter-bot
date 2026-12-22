# One native binary (bun compile, no JIT) on distroless: no bun, no node_modules, no shell, no root.
# Every runtime value comes from the bot-env Secret; the image carries no .env.
FROM oven/bun:1.5@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# Builds only for the platform it runs on, each arch has its own CI runner. Type errors fail it.
RUN bun compile --production src/main.ts --outfile /app/bot

FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
WORKDIR /app
ENV DOCKER=true
ENV NODE_ENV=production
COPY --from=builder --chown=nonroot:nonroot /app/bot ./bot
# drizzle migrations are read from disk at boot
COPY --from=builder --chown=nonroot:nonroot /app/drizzle ./drizzle
ENTRYPOINT ["/app/bot"]
