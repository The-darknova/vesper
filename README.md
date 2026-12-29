# Vesper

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
- Managed repositories are cloned inside `VESPER_REPOS_DIR` (default `./data/repos`, supporting relative paths, absolute paths, and `~/...`; layout: `<VESPER_REPOS_DIR>/<owner>/<name>`). `VESPER_WORKSPACES_DIR` is still accepted as a fallback alias.

## Local User Service (`systemd --user`)

Run Vesper as your own unprivileged user (never root) so it inherits your SSH agent, `gh` auth, and Git config:

```bash
make install-service
systemctl --user enable --now vesper
journalctl --user -u vesper -f
```

- Env config: `~/.config/vesper/env` (`chmod 600`; precedence: process env -> `VESPER_ENV_FILE` -> `./.env` -> `~/.config/vesper/env`).
- SQLite DB: `~/.local/share/vesper/vesper.db` (`~/` expanded automatically).
- Managed repos: `~/vesper-repos/<owner>/<name>` (optional immediate remote clone via the **Clone now** toggle on Fleet).
- Git identity: commits inherit your `~/.gitconfig` `user.name`/`user.email` unless `VESPER_GIT_AUTHOR_NAME`/`VESPER_GIT_AUTHOR_EMAIL` are set (falling back to `Vesper <vesper@local>` only when unset).
- Uninstall (preserves config, DB, and repos): `make uninstall-service`.

## Verification

```bash
make lint      # Biome + tsc --noEmit
make build     # Vite client + esbuild server
make test      # Vitest unit & integration suites
make test-e2e  # Playwright browser E2E suite
make check     # lint + build + test
```

See [AGENTS.md](./AGENTS.md), [docs/ROADMAP.md](./docs/ROADMAP.md), and [docs/adr/0001-initial-architecture.md](./docs/adr/0001-initial-architecture.md) for engineering conventions and architectural decisions.
