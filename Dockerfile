FROM oven/bun:1.4.5

# Prisma uses the system OpenSSL libraries for generation and migrations.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json bun.lock ./
COPY frontend/package.json frontend/
COPY backend/package.json backend/
COPY packages/contracts/package.json packages/contracts/
RUN bun install --frozen-lockfile

COPY packages/contracts/src packages/contracts/src
COPY backend/prisma backend/prisma
COPY backend/prisma.config.ts backend/tsconfig.json backend/
COPY backend/src backend/src
RUN bun run --cwd backend db:generate
COPY frontend frontend

ENV BIND_HOST=0.0.0.0 PORT=3000
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD bun -e "process.exit((await fetch('http://127.0.0.1:' + process.env.PORT + '/api/planner')).status === 200 ? 0 : 1)"
CMD ["bun", "backend/src/index.ts"]
