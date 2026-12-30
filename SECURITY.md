# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release on the `1.x` line:

| Version | Supported |
| :------ | :-------- |
| `1.x`   | Yes       |
| `< 1.0` | No        |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Report vulnerabilities privately using either:

1. **GitHub Security Advisories** (preferred): [Report a vulnerability](https://github.com/The-darknova/vesper/security/advisories/new)
2. **Email**: `dannybloodfallen@gmail.com` with the subject prefix `[SECURITY]`

Please include:

- A clear description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected version, commit hash, and operating system / Node.js version
- Any suggested remediation if known

### Response Expectations

- **Acknowledgement**: within 72 hours
- **Initial triage & severity assessment**: within 7 days
- **Fix & coordinated disclosure**: as quickly as practical based on severity, with reporter credit if desired

## Local-First Security Model

Vesper is designed as a **local, self-hosted** orchestration service running as your own unprivileged user account. Key built-in safeguards include:

- **Loopback binding**: defaults to `VESPER_HOST=127.0.0.1` (do not expose directly to the public internet without an authenticating reverse proxy).
- **CSRF & request hardening**: validates `Host`/`Origin` and rejects cross-site `Sec-Fetch-Site` requests on mutating endpoints, enforces a 512 KB JSON body limit, and sets a restrictive `Content-Security-Policy` header.
- **Safe subprocess execution**: executes `git`, `gh`, and agent CLIs exclusively with `shell: false` (`spawn`/`execFile`), strict input validation, process-group cancellation, timeout enforcement, and `core.hooksPath=/dev/null` for Git operations.
- **Fail-closed gating**: auditor verification fails closed when explicit pass confirmation is absent; merge conflict detection fails closed on unexpected Git exit codes; external public actions always pause in `Waiting for Approval`.
- **URL & markup sanitization**: sanitizes external links with `toSafeHttpUrl` (rejecting `javascript:` and `data:` schemes) and escapes Pango markup before desktop notifications.
- **Credential hygiene**: inherits your local SSH agent and `gh` authentication without storing tokens in SQLite or committing secrets to the repository.

If you discover a bypass of any of these controls, please report it privately using the channels above.
