# Design Decisions

## Atomic job claiming
**Options considered:** application-level lock table vs. Postgres row locking.
**Chosen:** `SELECT ... FOR UPDATE SKIP LOCKED` inside a transaction, claiming
a batch of due jobs and immediately marking them `claimed`.
**Trade-off:** ties the design to Postgres, but avoids building and
maintaining a separate distributed lock — the guarantee comes for free from
the database's MVCC, and it holds even with dozens of worker processes.

## Job lifecycle as a status column, not a state machine library
**Chosen:** a single `status` text column with a CHECK constraint, and every
transition is an explicit `UPDATE` in application code.
**Trade-off:** simpler to reason about and debug (you can read history
straight from `job_executions`), at the cost of not getting automatic
guard-rails against illegal transitions — those are enforced in code review,
not the schema.

## Retry strategy stored per-queue, not per-job-type
**Chosen:** a `retry_policies` row per queue (strategy, max_attempts,
base_delay_ms), with an optional per-job `max_attempts` override.
**Trade-off:** less granular than per-job-type policies, but matches how
teams actually configure queues in practice (e.g. "the emails queue retries
aggressively, the analytics queue doesn't").

## Scheduling via an in-app poller, not external cron
**Chosen:** a scheduler process that polls `scheduled_jobs` every N seconds
and enqueues due jobs, using the same `SKIP LOCKED` pattern so multiple
scheduler instances can't double-enqueue.
**Trade-off:** no external cron dependency, but the scheduler itself is a
single point of failure unless run redundantly (which the locking makes
safe to do).

## Dashboard updates via polling, not WebSockets
**Chosen:** the dashboard polls `/metrics`, `/workers`, `/queues/:id/jobs`
every few seconds.
**Trade-off:** less real-time than WebSockets, but far simpler to get
correct under time pressure — no connection-state management, reconnect
logic, or broadcast fan-out to build. Listed as a bonus feature if time
allows.

## Auth: JWT, one implicit org per user
**Chosen:** simple email/password + JWT, with an org auto-created per user
rather than a full invite/multi-user-org flow.
**Trade-off:** doesn't support team collaboration, but that wasn't in the
core requirements — the schema (`organizations` table, separate from
`users`) is already shaped to add multi-user orgs later without a schema
migration.

## What to test first if time is short
1. Atomic claim — spin up two workers against the same job set, assert no
   job is ever claimed twice.
2. Backoff math — fixed/linear/exponential delay calculations.
3. Lifecycle transitions — a job that fails `max_attempts` times ends in
   `dead` and has a `dead_letter_queue` row; a job that succeeds on retry
   ends in `completed`.
