# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Open-source repository governance: MIT `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, and `CHANGELOG.md`.
- GitHub issue forms (`bug_report.yml`, `feature_request.yml`, `config.yml`), pull request template, CI workflow (`check` + Playwright `e2e`), and Dependabot configuration.

## [1.0.0] - 2026-12-30

### Added

- Local, self-hosted multi-agent repository orchestration service backed by Hono, Server-Sent Events (SSE), and `node:sqlite` (WAL mode).
- React 19 + Vite + Tailwind CSS v4 dashboard with **Overview**, **Fleet**, **Orchestration**, and **HITL Kanban Gate Board** views.
- Unified 7-bot named roster across `agy`, `claude`, `codex`, `opencode`, and custom CLI providers.
- Repository category governance (`maintainer`, `collaborator`, `contributor`) with hard contributor attribution and guidelines guards.
- Visual cron and interval schedule builder with presets, UTC-to-local hints, upcoming runs preview, and inline routine editing.
- Live Kanban animations with elapsed timers, phase indicators, and WCAG-friendly **Pause Motion / Resume Motion** toggle.
- Evening Star Prism multi-format icon suite (`svg`, `ico`, PNG 16-1024, maskable PWA, monochrome) and `site.webmanifest`.
- `systemd --user` installation and uninstallation scripts for unprivileged local operation.

### Security

- Hardened subprocess runner with `spawn` (`shell: false`), process-group termination, `AbortSignal`, buffer limits, and EPIPE handling.
- Enforced `core.hooksPath=/dev/null` on Git invocations, fail-closed merge conflict detection, and fail-closed auditor verification.
- Locked gating target references (`TARGET_MISMATCH`), deterministic `replanTask` risk tiers, and mid-flight contributor policy enforcement.
- Added HTTP body size limits (`413`), cross-site `Sec-Fetch-Site` rejection (`403`), `Content-Security-Policy` headers, strict draft patch validation, and SSE subscriber/backpressure caps.
- Added SQLite `busy_timeout`, `user_version = 2` schema migrations, performance/unique indexes, and transactional maintenance pruning.
- Added frontend `AbortController` sequence guards, exponential-backoff SSE reconnection, root/route error boundaries with retry, and `toSafeHttpUrl` link sanitization.
- Added comprehensive regression tests in `tests/unit/security-hardening.test.ts`.
