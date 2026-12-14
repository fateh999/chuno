VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/fateh999/chuno/internal/version.Version=$(VERSION)

# Load .env for local runs, if there is one.
-include .env
export

.PHONY: run dev test lint build clean sqlc web seed demo demo-serve

AIR_VERSION := v1.67.4

run:
	go run -ldflags "$(LDFLAGS)" ./cmd/chuno serve

# Local development: start Postgres and MinIO with `docker compose up -d` first.
# Updates the database, then runs Go (rebuilt by air on change) on :8080 and
# Vite on :5173, which proxies /api to Go. Ctrl-C stops both.
dev: web/node_modules bin/air
	go run ./cmd/chuno migrate
	@trap 'trap - INT TERM EXIT; kill $$air $$vite 2>/dev/null; wait' INT TERM EXIT; \
	bin/air & air=$$!; \
	npm --prefix web run dev & vite=$$!; \
	wait

bin/air: Makefile
	GOBIN=$(CURDIR)/bin go install github.com/air-verse/air@$(AIR_VERSION)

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

# A demo gallery with sample photos in the current storage (local MinIO with
# CONTRIBUTING.md's .env). Development only: not part of the chuno binary.
seed:
	go run ./cmd/seed

# The browser-only demo (web/src/demo): the real screens on an in-memory API,
# with sample photos from web/demo-public. Built into web/dist-demo for
# GitHub Pages under /chuno/ (DEMO_BASE changes it); never part of the binary.
demo: web/node_modules
	cd web && npx vite build --mode demo

# Serves the demo build at http://localhost:4173/chuno/.
demo-serve: demo
	cd web && npx vite preview --mode demo --port 4173 --strictPort

# Regenerate internal/db/dbgen from migrations/ and queries/.
sqlc:
	go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate

web: web/node_modules
	cd web && npm run build

web/node_modules: web/package-lock.json
	cd web && npm ci
	@touch $@

clean:
	rm -rf bin web/dist/app web/dist-demo
