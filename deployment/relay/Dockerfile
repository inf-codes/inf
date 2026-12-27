# syntax=docker/dockerfile:1
# Build from the repository root with this Dockerfile's allowlisted context.
FROM rust:1.100.1-slim-bookworm@sha256:47145dcd375f5f2a29b245a79009b5a341c6001cf42e9bff5f5e5ab9f4abf16a AS build
WORKDIR /workspace
COPY Cargo.toml Cargo.lock ./
COPY apps/ ./apps/
COPY packages/ ./packages/
COPY plugins/ ./plugins/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/workspace/target \
    cargo build --locked --release --package inf-codes-relay --bin inf-codes-relay && \
    install -m 0555 target/release/inf-codes-relay /relay

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
COPY --from=build /relay /usr/local/bin/inf-codes-relay
ENV INF_CODES_RELAY_HOST=0.0.0.0 \
    INF_CODES_RELAY_PORT=8787 \
    INF_CODES_RELAY_CONFIG=/etc/inf-codes/relay.json
USER 10001:10001
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/inf-codes-relay"]
