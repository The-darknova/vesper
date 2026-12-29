.PHONY: help dev build lint test test-e2e check install-service uninstall-service

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-14s %s\n", $$1, $$2}'

dev: ## Run Hono API server + Vite dev server concurrently
	pnpm dev

build: ## Build client (Vite) and server (esbuild) into dist/
	pnpm build

lint: ## Run Biome check and TypeScript typecheck (tsc --noEmit)
	pnpm lint

test: ## Run Vitest unit and integration suites
	pnpm test

test-e2e: ## Run Playwright end-to-end browser suite
	pnpm test:e2e

check: lint build test ## Run lint, build, and test (full verification gate)

install-service: build ## Install Vesper as an unprivileged systemd --user service
	./scripts/install-user-service.sh

uninstall-service: ## Stop and remove the systemd --user service (preserves data)
	./scripts/uninstall-user-service.sh
