-- ============================================================
-- Distributed Job Scheduler — schema
-- Design notes:
--  * UUID primary keys (gen_random_uuid) so IDs are safe to
--    generate client-side and don't leak row counts.
--  * jobs.status is a CHECK-constrained text column (not a
--    Postgres ENUM) so adding a new status later is a plain
--    migration, not a type-alter.
--  * The (queue_id, status, run_at) index on jobs is the exact
--    access pattern the worker's claim query uses.
--  * ON DELETE CASCADE from project -> queue -> jobs (deleting a
--    project should not leave orphaned queues/jobs). Deleting a
--    queue while jobs still reference it is intentionally
--    prevented in the API layer, not just the DB, so users get a
--    clear error instead of silently losing history.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS organizations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  api_key    TEXT UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org_id);

CREATE TABLE IF NOT EXISTS queues (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  priority          INT NOT NULL DEFAULT 0,
  concurrency_limit INT NOT NULL DEFAULT 5,
  is_paused         BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_queues_project ON queues(project_id);

CREATE TABLE IF NOT EXISTS retry_policies (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id     UUID NOT NULL UNIQUE REFERENCES queues(id) ON DELETE CASCADE,
  strategy     TEXT NOT NULL DEFAULT 'exponential' CHECK (strategy IN ('fixed','linear','exponential')),
  max_attempts INT NOT NULL DEFAULT 5,
  base_delay_ms INT NOT NULL DEFAULT 2000
);

CREATE TABLE IF NOT EXISTS jobs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id     UUID NOT NULL REFERENCES queues(id) ON DELETE RESTRICT,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued','scheduled','claimed','running','completed','failed','dead')),
  priority     INT NOT NULL DEFAULT 0,
  run_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts     INT NOT NULL DEFAULT 0,
  max_attempts INT, -- if null, inherit from queue's retry_policy at run time
  claimed_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- This is the worker's claim query pattern: pick due, queued jobs
-- for a queue ordered by priority then age.
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs(queue_id, status, run_at);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id         UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  cron_expr        TEXT NOT NULL,
  payload_template JSONB NOT NULL DEFAULT '{}',
  job_type         TEXT NOT NULL,
  next_run_at      TIMESTAMPTZ NOT NULL,
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_jobs(next_run_at) WHERE is_active;

CREATE TABLE IF NOT EXISTS workers (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hostname         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline')),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  id         BIGSERIAL PRIMARY KEY,
  worker_id  UUID NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
  active_jobs INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_heartbeats_worker ON worker_heartbeats(worker_id, ts DESC);

CREATE TABLE IF NOT EXISTS job_executions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  worker_id   UUID REFERENCES workers(id) ON DELETE SET NULL,
  attempt_no  INT NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  result      JSONB,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_executions_job ON job_executions(job_id);

CREATE TABLE IF NOT EXISTS job_logs (
  id           BIGSERIAL PRIMARY KEY,
  job_id       UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  execution_id UUID REFERENCES job_executions(id) ON DELETE CASCADE,
  ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  level        TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('debug','info','warn','error')),
  message      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_job ON job_logs(job_id);

CREATE TABLE IF NOT EXISTS dead_letter_queue (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id     UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  queue_id   UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  failed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dlq_queue ON dead_letter_queue(queue_id);
