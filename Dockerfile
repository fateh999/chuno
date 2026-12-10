# syntax=docker/dockerfile:1

# Chuno image: one static Go binary with the React app embedded, on distroless.
# Both build stages run on the build machine's own platform and cross-compile,
# so a multi-platform build (linux/amd64 + linux/arm64) needs no emulation.

FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine AS build
ARG TARGETOS TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /src/web/dist/app ./web/dist/app
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags "-s -w -X github.com/fateh999/chuno/internal/version.Version=${VERSION}" \
    -o /out/chuno ./cmd/chuno

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/chuno /chuno
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/chuno"]
CMD ["serve"]
