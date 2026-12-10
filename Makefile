VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/fateh999/chuno/internal/version.Version=$(VERSION)

# Load .env for local runs, if there is one.
-include .env
export

.PHONY: run test lint build clean sqlc web

run:
	go run -ldflags "$(LDFLAGS)" ./cmd/chuno serve

test: web/node_modules
	go test -race ./...
	cd web && npm test

lint: web/node_modules
	go vet ./...
	golangci-lint run
	cd web && npm run typecheck && npm run lint

# The frontend goes into web/dist/app, which the Go binary embeds.
build: web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/chuno ./cmd/chuno

# Regenerate internal/db/dbgen from migrations/ and queries/.
sqlc:
	go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate

web: web/node_modules
	cd web && npm run build

web/node_modules: web/package-lock.json
	cd web && npm ci
	@touch $@

clean:
	rm -rf bin web/dist/app
