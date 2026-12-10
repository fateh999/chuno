VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/fateh999/chuno/internal/version.Version=$(VERSION)

# Load .env for local runs, if there is one.
-include .env
export

.PHONY: run test lint build clean sqlc

run:
	go run -ldflags "$(LDFLAGS)" ./cmd/chuno serve

test:
	go test -race ./...

lint:
	go vet ./...
	golangci-lint run

build:
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/chuno ./cmd/chuno

# Regenerate internal/db/dbgen from migrations/ and queries/.
sqlc:
	go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate

clean:
	rm -rf bin
