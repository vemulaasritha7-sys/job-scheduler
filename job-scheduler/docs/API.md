# API Documentation

Base URL: `http://localhost:4000`
Auth: `Authorization: Bearer <token>` (obtained from `/auth/login` or `/auth/signup`)

## Auth
### POST /auth/signup
Body: `{ "email": "...", "password": "...", "orgName": "..." }`
201: `{ token, user, organization }`

### POST /auth/login
Body: `{ "email": "...", "password": "..." }`
200: `{ token, user }`

## Projects
### POST /projects (auth)
Body: `{ "name": "..." }` -> 201 project (includes `api_key`)
### GET /projects (auth)
200: `{ data: [project...] }`

## Queues
### POST /projects/:projectId/queues (auth)
Body: `{ "name", "priority"?, "concurrencyLimit"?, "retryStrategy"?, "maxAttempts"?, "baseDelayMs"? }`
### GET /projects/:projectId/queues (auth)
Returns queues with live `backlog` and `running_count` counts.
### PATCH /queues/:queueId (auth)
Body: any of `{ "priority", "concurrencyLimit", "isPaused" }`

## Jobs
### POST /queues/:queueId/jobs (auth)
Single: `{ "type", "payload"?, "runAt"?, "priority"? }`
Batch: `{ "jobs": [{ "type", "payload", "runAt"?, "priority"? }, ...] }`
201: `{ data: [job...] }`

### POST /queues/:queueId/scheduled-jobs (auth)
Body: `{ "name", "cronExpr", "jobType", "payloadTemplate"? }`

### GET /queues/:queueId/jobs?status=&page=&limit= (auth)
200: `{ data, page, limit, total }`

### GET /jobs/:jobId (auth)
200: job row + `executions[]` + `logs[]`

### POST /jobs/:jobId/retry (auth)
Requeues a `failed`/`dead` job. 409 if job isn't in a retryable state.

## Workers & Metrics
### GET /workers (auth) - worker list with online/offline status and active job count
### GET /metrics (auth) - job status counts, DLQ count, jobs completed in the last hour

## Error shape
All errors: `{ "error": { "code": "SOME_CODE", "message": "human readable" } }`
