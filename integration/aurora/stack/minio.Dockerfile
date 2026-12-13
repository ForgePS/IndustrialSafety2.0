# MinIO publishes no images or binaries any more, so the stack builds its last release from source.
FROM golang:1.24 AS build
RUN git clone --depth 1 --branch RELEASE.2025-10-15T17-29-55Z https://github.com/minio/minio /src
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -o /minio .

FROM debian:bookworm-slim
COPY --from=build /minio /usr/bin/minio
ENTRYPOINT ["minio"]
