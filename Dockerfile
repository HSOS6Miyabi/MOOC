# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS web
WORKDIR /build/frontend
RUN npm install --global pnpm@10
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN --mount=type=cache,id=smartcourse-pnpm-store,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile --prefer-offline
COPY frontend/index.html frontend/encoding.html frontend/tsconfig.json frontend/vite.config.ts frontend/components.json ./
COPY frontend/src ./src
COPY frontend/public ./public
COPY frontend/vendor ./vendor
RUN pnpm build

FROM rust:1.92-bookworm AS rust
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends cmake pkg-config libssl-dev
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY backend/ backend/
COPY docs/AI_INTEGRATION_GUIDE.md docs/AI_INTEGRATION_GUIDE.md
RUN --mount=type=cache,id=smartcourse-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=smartcourse-cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=smartcourse-cargo-target,target=/build/target \
    cargo build --release --locked && cp /build/target/release/smartcourse /build/smartcourse

FROM debian:bookworm-slim AS runtime
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 curl ffmpeg libreoffice-writer libreoffice-impress libreoffice-calc fonts-noto-cjk fonts-liberation
RUN useradd --create-home --uid 10001 smartcourse && mkdir -p /app/frontend /data && chown -R smartcourse:smartcourse /app /data
WORKDIR /app
COPY --from=rust /build/smartcourse /usr/local/bin/smartcourse
COPY --from=web /build/frontend/dist /app/frontend/dist
ENV STORAGE_PATH=/data BIND_ADDRESS=0.0.0.0:18300 RUST_LOG=smartcourse=info
USER smartcourse
EXPOSE 18300
ENTRYPOINT ["smartcourse"]
