# Repo Conductor

Local, self-hosted multi-agent repository orchestration service and human-in-the-loop Kanban dashboard bridging local agent CLIs, `git`, and GitHub (`gh`) across Maintainer, Collaborator, and Open Source Contributor workflows.

## Architecture Overview

- **Overview (`/`)**: Live and historical agent activity telemetry, KPIs, SVG charts, and Bot x Repository activity matrix backed by SSE.
- **Fleet (`/fleet`)**: Repository registration and category rule enforcement (`maintainer`, `collaborator`, `contributor`) with guideline inspection.
- **Orchestration (`/orchestration`)**: Unified roster of named agent bots, cron/interval scheduled routines, and Main Checker dispatch runs.
- **Kanban (`/kanban`)**: Human-in-the-loop approval board with comment-driven replanning, Worker + Auditor execution phases, and risk-tiered gating (`Done` vs `Waiting for Approval`).

## Quick Start

```bash
cp .env.example .env
pnpm install
make dev
```

- API server runs on `http://127.0.0.1:3001` (`PORT`).
- Vite UI dev server runs on `http://localhost:5173` (proxying `/api` to `127.0.0.1:3001`).

## Verification

```bash
make lint      # Biome + tsc --noEmit
make build     # Vite client + esbuild server
make test      # Vitest unit & integration suites
make test-e2e  # Playwright browser E2E suite
make check     # lint + build + test
```

See [AGENTS.md](./AGENTS.md), [docs/ROADMAP.md](./docs/ROADMAP.md), and [docs/adr/0001-initial-architecture.md](./docs/adr/0001-initial-architecture.md) for engineering conventions and architectural decisions.
