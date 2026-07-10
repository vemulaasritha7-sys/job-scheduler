# Distributed Job Scheduler

A production-inspired job scheduling platform: REST API, Postgres-backed
queues, a worker service that atomically claims and executes jobs, a cron
scheduler, and a live dashboard.

## Quick start (get it running in ~5 minutes)

**1. Start Postgres**
```bash
docker compose up -d
```
(No Docker? Install Postgres locally and create a database named `job_scheduler`.)

**2. Install & configure the backend**
```bash
cd backend
npm install
cp .env.example .env
```

**3. Apply the schema**
```bash
npm run migrate
```

**4. Seed demo data (optional but recommended for a quick demo)**
```bash
npm run seed-demo
```
This prints a login (`demo@example.com` / `demo1234`) and creates a queue with 8 sample jobs.

**5. Start everything (3 terminals)**
```bash
npm run dev        # terminal 1: API + dashboard, http://localhost:4000
npm run worker     # terminal 2: worker process (repeat in more terminals to test concurrency)
npm run scheduler  # terminal 3: cron scheduler
```

**6. Open the dashboard**
Visit `http://localhost:4000`, log in with the demo credentials. You'll see
jobs move Queued → Running → Completed/Dead in real time (the seed data
uses a job type that fails ~40% of the time, so you'll see retries and a
few land in the Dead Letter Queue — click "Retry" to requeue them).

## Project layout
```
backend/
  src/db/schema.sql      # full schema — see comments for design rationale
  src/server.js          # Express API
  src/routes/            # auth, projects, queues, jobs, workers/metrics
  src/worker.js          # atomic claiming, execution, retries, DLQ, heartbeats
  src/scheduler.js       # cron polling, enqueues due jobs
frontend/public/index.html  # dashboard (no build step — plain HTML/JS)
docs/                    # architecture diagram, ER diagram, API docs, design decisions
docker-compose.yml       # Postgres for local dev
```

## Testing atomic claiming (the core reliability property)
Run `npm run worker` in two or more terminals at once, then create a
batch of jobs. Watch `job_executions` — each `job_id` should have exactly
one row with `status='running'` or later at a time; no job is ever picked
up by two workers simultaneously (`FOR UPDATE SKIP LOCKED` guarantees this
at the database level).

## API summary
See `docs/API.md` for full endpoint documentation.

| Endpoint | Purpose |
|---|---|
| `POST /auth/signup`, `/auth/login` | Auth |
| `POST/GET /projects` | Manage projects |
| `POST/GET/PATCH /projects/:id/queues`, `/queues/:id` | Manage queues |
| `POST /queues/:id/jobs` | Create immediate/delayed/batch jobs |
| `POST /queues/:id/scheduled-jobs` | Create a cron job |
| `GET /queues/:id/jobs`, `GET /jobs/:id` | List / inspect jobs |
| `POST /jobs/:id/retry` | Retry a failed/dead job |
| `GET /workers`, `GET /metrics` | Worker health & system metrics |

## What's intentionally minimal (given the timeline)
- Dashboard is server-rendered plain HTML/JS, not React — swap in a
  framework if you have time, the API doesn't change.
- Only a few demo job "handlers" are registered in `worker.js`
  (`noop`, `sleep`, `fail-sometimes`) — add real ones for your use case.
- No automated test suite is included yet — see `docs/DESIGN_DECISIONS.md`
  for what to prioritize testing first if you have time (atomic claim +
  backoff math).
