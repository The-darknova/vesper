<p align="center">
  <img src="./public/icons/vesper-icon.svg" alt="Vesper" width="80" height="80" />
</p>

<h1 align="center">Vesper</h1>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-9B8CFF.svg" alt="MIT License" /></a>
  <a href="https://github.com/The-darknova/vesper/actions/workflows/ci.yml"><img src="https://github.com/The-darknova/vesper/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13.0-34D399.svg" alt="Node.js 22.13+" />
</p>

<p align="center">
  Local, self-hosted multi-agent repository orchestration service and human-in-the-loop Kanban dashboard bridging local agent CLIs, <code>git</code>, and GitHub (<code>gh</code>) across Maintainer, Collaborator, and Open Source Contributor workflows.
</p>

<p align="center">
  <img src="./docs/screenshots/overview.png" alt="Vesper Control Room Overview" width="100%" />
</p>

---

## Why Vesper

Vesper acts as a local control plane for autonomous coding and review agents. Instead of letting headless CLI agents push directly to public repositories without oversight, Vesper separates **discovery**, **planning**, **isolated execution**, **independent auditing**, and **human approval** behind strict repository category policies.

- **Local-first & self-hosted**: runs on your own machine with `node:sqlite` (WAL mode), inheriting your local SSH agent, `gh` auth, and `~/.gitconfig` identity.
- **Multi-provider agent fleet**: orchestrates 7 specialized named bots across `agy`, `claude`, `codex`, `opencode`, or custom CLI binaries.
- **Category-aware safety guards**: enforces repository governance and hard contributor attribution checks before any branch or PR work begins.
- **Real-time observability**: streams live execution events, bot heartbeats, and state changes to the dashboard over SSE.

## Repository Category Policies

Every registered repository belongs to one of three governance categories that control what agents may propose, execute, and auto-complete:

| Category                    | Typical Scope             | Risk Tiers & Autonomy                                                                                        | Hard Guards                                                                                                                         |
| :-------------------------- | :------------------------ | :----------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **Maintainer**              | Repos you own or maintain | Issue triage, PR reviews, E2E checks, conflict resolution, and `safe_validated_merge` after passing checks   | External public actions still pause in `Waiting for Approval`                                                                       |
| **Collaborator**            | Shared team repositories  | Inspect guidelines, claim issues, implement changes, iterate on review feedback, file evidence-backed issues | Respects repository branch and review policies                                                                                      |
| **Open Source Contributor** | Upstream external repos   | Guidelines inspection, claim/attribution workflows, clean PR iteration once claimed                          | **Hard block:** never branches, edits, or opens a PR until `CONTRIBUTING.md` is inspected and attribution/claim rules are satisfied |

Risk tiers gate task completion automatically:

- `safe_internal`: completes directly into **Done** once Worker and Auditor pass.
- `safe_validated_merge`: merges and moves to **Done** only after automated checks pass and no conflicts exist.
- `external_public_action`: always pauses in **Waiting for Approval** so you can inspect or edit the exact draft payload (comment, PR body, commit message) before publishing to GitHub.

---

## Dashboard Walkthrough

### Control Room Overview (`/`)

Live and historical telemetry across your entire bot fleet, backed by Server-Sent Events (SSE):

- **KPI Strip**: Active / Idle / Error bot counts, Queued / Waiting HITL gates, Tasks Done / Rejected, Policy Guards enforced, and Mean Duration.
- **Activity Over Time**: Continuous `6H` / `12H` / `24H` hourly timeline with stacked status bars (`Info`, `Completed`, `Waiting`, `Blocked/Error`), monotone cubic trend overlay, interactive series filter legend, keyboard navigation (`ArrowLeft`/`ArrowRight`/`Escape`), click-to-pin floating tooltip, and an accessible semantic table fallback.
- **Outcomes by Category & Risk Tier**: Interactive donut ring and stacked category bars slicing tasks by `safe_internal`, `safe_validated_merge`, and `external_public_action`.
- **Agent Bot Status, Fleet Readiness & Activity Matrix**: Explicit doing vs not-doing breakdown for every named bot, completion meter, and clickable Bot x Repository activity matrix inspector.

### HITL Kanban Gate Board (`/kanban`)

<p align="center">
  <img src="./docs/screenshots/kanban.png" alt="Vesper HITL Kanban Gate Board" width="100%" />
</p>

A 5-stage human-in-the-loop pipeline (`Queued for Approval`, `In Execution / Auditing`, `Waiting for Approval`, `Done`, `Rejected`) with both **Kanban** and **Table** views:

- **Live Mission Control Strip**: displays actively working bots with clickable pills that jump directly to the active task drawer, or standby readiness summary when idle.
- **Purposeful Motion & Accessibility**: active execution cards show an indeterminate progress rail, subtle sheen, 3-bar equalizer, elapsed timer, and 2-step `Worker -> Audit` phase indicator. Respects `prefers-reduced-motion` and includes an explicit **Pause Motion / Resume Motion** toggle (WCAG 2.2.2).
- **Comment-Driven Replanning**: discuss proposed actions with the orchestrator in a threaded drawer before approving dispatch.
- **Dual-Phase Execution & Draft Editing**: Worker executes in an isolated repo lock, Auditor independently validates checks and policy compliance, and external payloads can be edited inline before clicking **Approve & Publish**.

### Orchestration & Visual Cron Scheduler (`/orchestration`)

<p align="center">
  <img src="./docs/screenshots/orchestration.png" alt="Vesper Orchestration and Visual Cron Builder" width="100%" />
</p>

Manage the unified roster of 7 named agent bots, configure scheduled Checker routines, inspect preflight diagnostics (`git`, `gh`, auth, agent CLIs), and review Checker dispatch history:

| Bot Name                   | Role                | Default Provider | Responsibility                                                   |
| :------------------------- | :------------------ | :--------------- | :--------------------------------------------------------------- |
| **Atlas-Checker**          | `checker`           | `agy`            | Scans enabled repos and dispatches triage/review sub-agents      |
| **Sage-Triage**            | `triage`            | `claude`         | Analyzes issues, classifies priority, and drafts action plans    |
| **Forge-Implementer**      | `implementer`       | `codex`          | Writes code changes and runs verification checks                 |
| **Vigil-Reviewer**         | `reviewer`          | `claude`         | Reviews pull requests and drafts structured review feedback      |
| **Sentinel-Auditor**       | `auditor`           | `agy`            | Independently verifies checks, diffs, and category policy guards |
| **Probe-E2ETester**        | `e2e_tester`        | `opencode`       | Runs end-to-end verification and captures evidence               |
| **Merge-ConflictResolver** | `conflict_resolver` | `codex`          | Detects and resolves merge conflicts cleanly                     |

**Visual Cron & Interval Builder:**

- One-click presets (`Every 15m`, `Every 30m`, `Hourly`, `Every 6h`, `Daily 09:00 UTC`, `Weekdays 09:00 UTC`, `Mon 09:00 UTC`).
- 5 structured modes (`Interval`, `Hourly`, `Daily`, `Weekly`, `Custom`) supporting both 5-field UTC cron expressions and `every:<N>(s|m|h)` intervals.
- Live human-readable description, UTC-to-local time conversion hint, next 3 upcoming runs preview, and inline routine editing.

### Repository Fleet (`/fleet`)

<p align="center">
  <img src="./docs/screenshots/fleet.png" alt="Vesper Repository Fleet and Policy Rules" width="100%" />
</p>

Register GitHub HTTPS/SSH URLs or local Git paths, assign governance categories and attribution rules (`auto_assign`, `require_claim_comment`, `require_maintainer_approval`, `none`), optionally clone immediately into `VESPER_REPOS_DIR`, and inspect repository `CONTRIBUTING.md` guidelines on demand.

---

## Prerequisites

- **Node.js 22+** (uses built-in `node:sqlite`)
- **pnpm** (`corepack enable` or standalone install; repo uses `pnpm@12.31.0`)
- **git** configured with your SSH key or credential helper
- **gh** (GitHub CLI), authenticated via `gh auth login`
- At least one local agent CLI (`agy`, `claude`, `codex`, `opencode`, or a custom executable)

## Quick Start

```bash
cp .env.example .env
pnpm install
make dev
```

- API server (Hono): `http://127.0.0.1:3001` (`PORT`)
- Web dashboard (Vite): `http://localhost:5173` (proxies `/api` to `127.0.0.1:3001`)
- Managed repositories are stored under `VESPER_REPOS_DIR` (layout: `<VESPER_REPOS_DIR>/<owner>/<name>`).

## Configuration

Copy `.env.example` to `.env` (or `~/.config/vesper/env` for the user service). Precedence order: process env -> `VESPER_ENV_FILE` -> `./.env` -> `~/.config/vesper/env`.

| Variable                       | Default            | Description                                                                                  |
| :----------------------------- | :----------------- | :------------------------------------------------------------------------------------------- |
| `PORT`                         | `3001`             | HTTP port for the Hono API server                                                            |
| `VESPER_HOST`                  | `127.0.0.1`        | Bind address (loopback recommended)                                                          |
| `VESPER_ALLOWED_HOSTS`         | _(empty)_          | Comma-separated extra allowed `Host`/`Origin`/`Referer` hostnames for reverse proxy access   |
| `VESPER_DB_PATH`               | `./data/vesper.db` | SQLite database path (supports `~/...`)                                                      |
| `VESPER_REPOS_DIR`             | `./data/repos`     | Directory for managed repository clones (`VESPER_WORKSPACES_DIR` accepted as fallback alias) |
| `VESPER_GH_BIN`                | `gh`               | Path or binary name for GitHub CLI                                                           |
| `VESPER_AGENT_BIN`             | _(empty)_          | Optional override for agent CLI binary                                                       |
| `GIT_BIN`                      | `git`              | Path or binary name for Git                                                                  |
| `VESPER_GIT_AUTHOR_NAME`       | _(empty)_          | Optional commit author name (inherits `~/.gitconfig` when empty)                             |
| `VESPER_GIT_AUTHOR_EMAIL`      | _(empty)_          | Optional commit author email (inherits `~/.gitconfig` when empty)                            |
| `VESPER_DESKTOP_NOTIFICATIONS` | `false`            | Set `true` to send local desktop alerts via `notify-send`                                    |

## Local User Service (`systemd --user`)

Run Vesper as your own unprivileged user (never root) so it inherits your SSH agent, `gh` auth, and Git config:

```bash
make install-service
systemctl --user enable --now vesper
journalctl --user -u vesper -f
```

- Env config: `~/.config/vesper/env` (`chmod 600`)
- SQLite DB: `~/.local/share/vesper/vesper.db`
- Managed repos: `~/vesper-repos/<owner>/<name>`
- Uninstall (preserves config, DB, and repos): `make uninstall-service`

---

## Architecture & Repository Layout

| Path                   | Purpose                                                                                                 |
| :--------------------- | :------------------------------------------------------------------------------------------------------ |
| `src/shared/`          | Shared TypeScript types, API contracts, validation, and cron schedule builder/matcher                   |
| `src/server/db/`       | `node:sqlite` schema, WAL client, crash recovery, idempotent bot seed, and repositories                 |
| `src/server/adapters/` | Safe subprocess execution (`shell: false`), `git`, `gh`, and agent CLI adapters                         |
| `src/server/policy/`   | Repository category rules and contributor attribution hard guards                                       |
| `src/server/engine/`   | Scheduler, checker queue, orchestrator, per-repo locks, Worker/Auditor pipeline, telemetry              |
| `src/server/routes/`   | Hono REST API endpoints and SSE event stream                                                            |
| `src/client/`          | React 19 + Vite + Tailwind CSS v4 dashboard (Overview, Fleet, Orchestration, Kanban)                    |
| `public/`              | Evening Star Prism icons (`svg`, `ico`, `png` 16-1024, maskable PWA, monochrome) and `site.webmanifest` |
| `tests/`               | Vitest unit/integration suites and Playwright E2E browser tests                                         |
| `docs/`                | Architecture notes, ADRs (`docs/adr/`), `ROADMAP.md`, and README screenshots                            |

### Runtime & Security Safeguards

- **Safe Subprocess Execution**: All `git`, `gh`, and agent CLI calls use `execFile` with `shell: false` and strict input validation on branch names, URLs, model identifiers, and custom commands.
- **SQLite Integrity & Recovery**: WAL mode with `PRAGMA foreign_keys = ON`, automatic crash recovery on boot, and periodic maintenance pruning.
- **Concurrency & Local Binding**: Per-repository async locks prevent race conditions; loopback `Host`/`Origin` checks protect mutating REST routes.

## Development & Verification

```bash
make dev       # Run Hono API server + Vite dev server concurrently
make lint      # Run Biome check and TypeScript typecheck (tsc --noEmit)
make build     # Build client (Vite) and server (esbuild) into dist/
make test      # Run Vitest unit and integration suites
make test-e2e  # Run Playwright end-to-end browser suite
make check     # Full verification gate (lint + build + test)
```

To regenerate the **Evening Star Prism** icon suite (`public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`, and all PNG/SVG variants in `public/icons/`):

```bash
./scripts/generate-icons.sh
```

Requires `rsvg-convert` and ImageMagick (`magick`).

## Documentation

- [CONTRIBUTING.md](./CONTRIBUTING.md) - Setup, attribution guidelines, commit format, and PR checklist
- [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) - Community behavior standards and enforcement
- [SECURITY.md](./SECURITY.md) - Vulnerability reporting and local-first security model
- [CHANGELOG.md](./CHANGELOG.md) - Release history and notable changes
- [AGENTS.md](./AGENTS.md) - Repository conventions and engineering rules
- [docs/ROADMAP.md](./docs/ROADMAP.md) - Planned milestones and roadmap
- [docs/adr/0001-initial-architecture.md](./docs/adr/0001-initial-architecture.md) - Initial architecture decision record

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and our [Code of Conduct](./CODE_OF_CONDUCT.md) before opening an issue or pull request.

## Security

Please report security vulnerabilities privately as described in [SECURITY.md](./SECURITY.md). Do not open public issues for security bugs.

## License

Vesper is released under the [MIT License](./LICENSE). Copyright (c) 2026 Komlan Daniel ADJIWANOU.
