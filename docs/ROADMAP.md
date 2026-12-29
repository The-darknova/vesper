# Roadmap

## Milestone 1: Foundation, Contracts, and SQLite Persistence

- [x] Initialize `/init-project` layout, `pnpm` toolchain, and verification scripts
- [x] Define frozen shared types, adapter/policy ports, API contracts, and deterministic validators
- [x] Implement `node:sqlite` schema, WAL client, crash recovery, bot seed, and typed repositories

## Milestone 2: Subprocess Adapters and Category Policy Engine

- [ ] Safe subprocess runner (`shell: false`)
- [ ] `git`, `gh`, and local agent CLI adapters (`claude`, `codex`, `agy`, `opencode`, `custom`)
- [ ] Category policy engine and Open Source Contributor attribution hard guard

## Milestone 3: Orchestration Engine, Scheduler, and Risk-Tiered Gating

- [ ] Telemetry collector, cron/interval scheduler, and Main Checker queue
- [ ] Orchestrator planning, comment-to-replan loop, Worker + Auditor pipeline, and risk-tiered gating

## Milestone 4: Hono HTTP + SSE Server

- [ ] Wire REST routes and SSE stream in `src/server/app.ts`
- [ ] Full API + subprocess integration tests

## Milestone 5: React Web Dashboard

- [ ] Control-room shell and live SSE hook
- [ ] Overview, Fleet, Orchestration, and Kanban HITL pages

## Milestone 6: End-to-End Verification

- [ ] Playwright browser verification across all 4 pages and workflows
- [ ] Final verification gate (`make check` and `make test-e2e`)
