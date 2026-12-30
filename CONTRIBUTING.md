# Contributing to Vesper

Thank you for your interest in contributing to Vesper. This guide covers local setup, issue attribution, engineering conventions, commit style, and verification requirements before opening a pull request.

By participating in this project, you agree to abide by the [Code of Conduct](./CODE_OF_CONDUCT.md).

## Getting Started

### Prerequisites

- **Node.js 22+** (uses built-in `node:sqlite`)
- **pnpm** (`pnpm@12.31.0`, never `npm` or `yarn`)
- **git** configured with your SSH key or credential helper
- **gh** (GitHub CLI), authenticated via `gh auth login`
- At least one local agent CLI (`agy`, `claude`, `codex`, `opencode`, or a custom executable) for full live workflows

### Local Setup

```bash
git clone https://github.com/The-darknova/vesper.git
cd vesper
cp .env.example .env
pnpm install
make dev
```

- API server (Hono): `http://127.0.0.1:3001`
- Web dashboard (Vite): `http://localhost:5173`

Run `make help` to see all available Makefile targets.

## Issue Claiming & Attribution

Before starting work on any non-trivial feature or bug fix:

1. Search [open issues](https://github.com/The-darknova/vesper/issues) and [open pull requests](https://github.com/The-darknova/vesper/pulls) to avoid duplicate effort.
2. For bugs or feature proposals without an existing issue, open one using the structured templates in `.github/ISSUE_TEMPLATE/`.
3. Comment on the issue to claim it and briefly outline your planned approach before branching or opening a PR.
4. Keep each pull request focused on a single cohesive change.

For security vulnerabilities, do **not** open a public issue. Follow [SECURITY.md](./SECURITY.md).

## Development & Architecture Standards

Please review [AGENTS.md](./AGENTS.md) for the repository layout and conventions. Key invariants enforced across Vesper:

- **Package manager**: Always use `pnpm` and `Makefile` targets (`make lint`, `make build`, `make test`, `make test-e2e`, `make check`).
- **Formatting & type safety**: Code must pass Biome formatting/linting (`biome check .`) and strict TypeScript checking (`tsc --noEmit`).
- **Subprocess safety**: Execute external tools (`git`, `gh`, agent CLIs) exclusively with `shell: false` (`spawn`/`execFile`) and validate untrusted arguments (branch names, URLs, model names, custom commands).
- **Database integrity**: Use Node.js `node:sqlite` (`DatabaseSync`) with WAL mode, `PRAGMA foreign_keys = ON`, and explicit schema migrations when changing tables.
- **Category policy invariants**: Open Source Contributor tasks must never begin implementation, branching, or PR creation until repository guidelines are inspected and attribution/claim rules are satisfied.
- **Secrets & hygiene**: Never commit `.env`, credentials, local databases, or screenshots with sensitive data. Update `.env.example` when introducing environment variables.
- **Documentation**: Update `README.md` or `docs/` when architecture, APIs, or configuration change. Record major architectural decisions in `docs/adr/`.
- **Prose style**: Avoid em-dashes in code comments, documentation, UI copy, and commit messages; use `-` or `:`.

## Commit Messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional-scope>): <short imperative summary>
```

Common types:

- `feat:` New feature or user-facing capability
- `fix:` Bug fix or security hardening
- `docs:` Documentation updates
- `refactor:` Code restructuring without behavior change
- `test:` Adding or updating unit, integration, or E2E tests
- `chore:` Build, CI, tooling, or dependency maintenance

## Verification Checklist

Before opening or updating a pull request, run:

```bash
make check
```

For UI, routing, SSE, or end-to-end orchestration workflow changes, also run:

```bash
make test-e2e
```

If you do not have Playwright Chromium installed yet:

```bash
pnpm exec playwright install chromium
```

Include a concise summary of what changed, why, and the verification commands you ran in your PR description using the pull request template.

## License

By contributing to Vesper, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
