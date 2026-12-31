# syntax=docker/dockerfile:1
FROM rust:1.100.1-slim-bookworm@sha256:47145dcd375f5f2a29b245a79009b5a341c6001cf42e9bff5f5e5ab9f4abf16a AS build
WORKDIR /workspace
COPY Cargo.toml Cargo.lock ./
COPY apps/ ./apps/
COPY packages/ ./packages/
# Cargo loads the manifests of every workspace member. Only inf-relay and
# inf-transport are compiled here. Other members need target paths to parse.
RUN mkdir -p apps/core/src packages/plugin-host/src packages/plugin-host/tests && \
    touch apps/core/src/lib.rs packages/plugin-host/src/lib.rs packages/plugin-host/tests/worker.rs
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/workspace/target \
    cargo build --locked --release --package inf-relay --bin inf-relay && \
    install -m 0555 target/release/inf-relay /relay

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
COPY --from=build /relay /usr/local/bin/inf-relay
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/inf-relay"]
CMD ["serve", "127.0.0.1:7766"]
