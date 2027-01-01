# ADR 0002: Coordinator Role, Execution Queue, and Turn Summaries

- Status: Accepted
- Date: 2027-01-01

## Context

Live operation of Vesper revealed four architectural gaps:

1. Category governance rules were static UI copy and `CheckerEngine` ignored coordinator judgment, falling back to hardcoded attribution comments even on maintained repositories.
2. Agent bots could only be saved one row at a time and lacked editable per-agent prompts.
3. Approving multiple Kanban tasks while others ran immediately marked all of them `approved_dispatched`, creating bot status contention with no dedicated waiting queue.
4. Task details stored only the latest `workerResult` and `auditorResult` (clearing prior attempts on retry/replan), and there was no API or UI option to delete unwanted cards.

## Decisions

- **Persisted Category Policies (`category_policies`)**: Store customizable instruction lists per repository category (`maintainer`, `collaborator`, `contributor`) in SQLite with defaults seeded idempotently. Inject the live instructions into Checker, Orchestrator replan, Worker, and Auditor prompts.
- **Coordinator Decisions & Per-Bot Prompts**: Add `custom_prompt` on `agent_bots` and `PUT/PATCH /api/bots/batch` for atomic bulk saves. Let the `checker` bot (`Atlas-Checker`) emit structured `decisions[]` routing each issue/PR to specialist roles, while deterministically recomputing `riskTier` and enforcing contributor attribution guards in code.
- **FIFO Execution Queue (`queued_for_execution`)**: Add a `queued_for_execution` status (SQLite schema v3 migration preserving existing rows) and a concurrency-aware dispatcher in `ExecutionPipeline` controlled by `VESPER_MAX_CONCURRENT_TASKS` (default `2`). Approving or retrying a task while slots, repositories, or bots are busy places it in `Waiting for Execution` and auto-drains FIFO as work completes.
- **Turn History (`turns_json`) & Card Deletion**: Append immutable `TaskTurn` records across `checker`, `replan`, `policy_guard`, `worker`, `auditor`, and `publish` phases using `cleanAgentSummary()` to unwrap CLI JSON envelopes. Preserve `turns` across replans and retries. Add `DELETE /api/tasks/:id` (rejecting actively executing statuses with `409`).

## Consequences

- Existing v2 databases migrate transparently to v3 on startup via a transactional rebuild of `kanban_tasks`.
- Operators can queue multiple approvals safely without waiting on running jobs and inspect a clean chronological summary of every agent turn.
- Deleting cards requires explicit confirmation in the UI and refuses to delete tasks actively running in worker, auditing, or replanning states.
