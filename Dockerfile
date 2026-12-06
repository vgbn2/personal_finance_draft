ARG SOVEREIGN_SOURCE_REVISION=unverified
ARG SOVEREIGN_SOURCE_TREE=unverified

FROM golang:1.24-alpine AS go-builder
WORKDIR /src
COPY backend/go/go.mod ./
RUN go mod download 2>/dev/null || true
COPY backend/go/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /sovereign-feedd ./cmd/sovereign-feedd

FROM alpine:3.21 AS feedd-runtime
RUN mkdir -p /var/run/sovereign && chown 1000:1000 /var/run/sovereign
COPY --from=go-builder /sovereign-feedd /usr/local/bin/sovereign-feedd
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/sovereign-feedd"]

FROM node:24.19.0-bookworm AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    libsqlite3-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/api/package.json ./backend/api/
COPY backend/execution/package.json ./backend/execution/
COPY backend/mcp/package.json ./backend/mcp/
COPY frontend/dashboard/package.json ./frontend/dashboard/
RUN npm ci --ignore-scripts

COPY sv tsconfig.json ./
COPY backend/api ./backend/api
COPY backend/cpp_core ./backend/cpp_core
COPY backend/data ./backend/data
COPY backend/execution ./backend/execution
COPY backend/mcp ./backend/mcp
COPY backend/research ./backend/research
COPY backend/scripts ./backend/scripts
COPY backend/services ./backend/services
COPY frontend ./frontend
COPY shared ./shared
COPY configs ./configs
COPY tools ./tools

RUN npm run build \
    && cmake -S backend/cpp_core -B build/core \
      -DCMAKE_BUILD_TYPE=Release \
      -DSOVEREIGN_ENABLE_ONNX_RUNTIME=OFF \
    && cmake --build build/core --parallel --target sovereign_wealth

FROM node:24.19.0-bookworm-slim AS runtime

ARG SOVEREIGN_SOURCE_REVISION
ARG SOVEREIGN_SOURCE_TREE

LABEL org.opencontainers.image.revision="${SOVEREIGN_SOURCE_REVISION}" \
      io.sovereign.source-tree="${SOVEREIGN_SOURCE_TREE}" \
      io.sovereign.build-contract="2"

ENV NODE_ENV=production \
    SOVEREIGN_WEB_HOST=0.0.0.0 \
    SOVEREIGN_WEB_PORT=8787 \
    SOVEREIGN_BACKEND_BIN=/app/build/core/sovereign_wealth

WORKDIR /app

COPY --from=build --chown=node:node /app/package.json /app/package-lock.json /app/tsconfig.json /app/sv ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/backend/api ./backend/api
COPY --from=build --chown=node:node /app/backend/data ./backend/data
COPY --from=build --chown=node:node /app/backend/execution ./backend/execution
COPY --from=build --chown=node:node /app/backend/mcp ./backend/mcp
COPY --from=build --chown=node:node /app/backend/research ./backend/research
COPY --from=build --chown=node:node /app/backend/scripts ./backend/scripts
COPY --from=build --chown=node:node /app/backend/services ./backend/services
COPY --from=build --chown=node:node /app/frontend ./frontend
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/build/core/sovereign_wealth ./build/core/sovereign_wealth
COPY --from=build --chown=node:node /app/build/dashboard ./build/dashboard
COPY --from=build --chown=node:node /app/configs ./configs
COPY --from=build --chown=node:node /app/tools ./tools
COPY --from=build /usr/lib/x86_64-linux-gnu/libgomp.so.1* /usr/lib/x86_64-linux-gnu/

# What: Runtime writable directories and bind-mount anchor points.
# Does: Creates storage, workspace, and strategy mountpoint directories owned by node:node inside the image.
# Why: Host configs/strategies/{automated,curated} are runtime bind-mounts only; keeping clean mountpoints prevents pre-build symlinks from being baked into the image.
RUN mkdir -p storage/data storage/logs storage/runtime workspace configs/strategies/automated configs/strategies/curated \
    && chown -R node:node storage workspace configs/strategies

USER node

EXPOSE 8787

CMD ["node", "backend/api/app.ts"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
