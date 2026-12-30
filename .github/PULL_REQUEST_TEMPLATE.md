## Summary

<!-- Describe what this PR changes and why. -->

## Related Issue

<!-- Link related issue(s), e.g. Closes #123 -->

## Type of Change

- [ ] Bug fix (`fix`)
- [ ] New feature (`feat`)
- [ ] Refactor (`refactor`)
- [ ] Documentation (`docs`)
- [ ] Tests (`test`)
- [ ] Build, CI, or tooling (`chore`)

## Verification

- [ ] `make check` passes (`biome check .`, `tsc --noEmit`, build, and Vitest suites)
- [ ] `make test-e2e` passes (required for UI, routing, SSE, or workflow changes)

```text
Paste relevant test output summary here.
```

## Safety & Conventions Checklist

- [ ] External CLI invocations (`git`, `gh`, agent CLIs) use `shell: false` with validated inputs
- [ ] No secrets, `.env` files, or local SQLite databases are committed
- [ ] Open Source Contributor policy/attribution hard guards remain intact
- [ ] Documentation (`README.md`, `docs/`, `docs/adr/`) updated if architecture or configuration changed
- [ ] No em-dashes in code comments, docs, UI copy, or commit messages (use `-` or `:`)
