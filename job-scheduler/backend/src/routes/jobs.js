const express = require("express");
const parser = require("cron-parser");
const pool = require("../db/pool");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth);

// Create job(s): immediate, delayed (runAt), or batch (jobs: [...]).
router.post("/queues/:queueId/jobs", async (req, res) => {
  const { queueId } = req.params;
  const { type, payload = {}, runAt, priority = 0, jobs } = req.body || {};

  const items = Array.isArray(jobs) && jobs.length ? jobs : [{ type, payload, runAt, priority }];
  for (const item of items) {
    if (!item.type) return res.status(400).json({ error: { code: "VALIDATION", message: "Each job requires a type" } });
  }

  const values = [];
  const rowsSql = items.map((item, idx) => {
    const base = idx * 5;
    values.push(queueId, item.type, JSON.stringify(item.payload || {}), item.runAt || new Date().toISOString(), item.priority ?? 0);
    return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5})`;
  }).join(",");

  const { rows } = await pool.query(
    `INSERT INTO jobs (queue_id, type, payload, run_at, priority)
     VALUES ${rowsSql}
     RETURNING id, type, status, run_at, priority, created_at`,
    values
  );
  res.status(201).json({ data: rows });
});

// Cron / recurring jobs.
router.post("/queues/:queueId/scheduled-jobs", async (req, res) => {
  const { queueId } = req.params;
  const { name, cronExpr, jobType, payloadTemplate = {} } = req.body || {};
  if (!name || !cronExpr || !jobType) {
    return res.status(400).json({ error: { code: "VALIDATION", message: "name, cronExpr, jobType are required" } });
  }
  let nextRunAt;
  try {
    nextRunAt = parser.parseExpression(cronExpr).next().toISOString();
  } catch (err) {
    return res.status(400).json({ error: { code: "INVALID_CRON", message: "cronExpr could not be parsed" } });
  }
  const { rows } = await pool.query(
    `INSERT INTO scheduled_jobs (queue_id, name, cron_expr, job_type, payload_template, next_run_at)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [queueId, name, cronExpr, jobType, payloadTemplate, nextRunAt]
  );
  res.status(201).json(rows[0]);
});

// Paginated, filterable job listing.
router.get("/queues/:queueId/jobs", async (req, res) => {
  const { queueId } = req.params;
  const { status, page = 1, limit = 25 } = req.query;
  const clauses = ["queue_id=$1"];
  const values = [queueId];
  if (status) { clauses.push(`status=$${values.length + 1}`); values.push(status); }
  const offset = (Math.max(1, Number(page)) - 1) * Number(limit);
  values.push(Number(limit), offset);

  const { rows } = await pool.query(
    `SELECT id, type, status, priority, run_at, attempts, created_at, updated_at
     FROM jobs WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values
  );
  const countRes = await pool.query(`SELECT COUNT(*) FROM jobs WHERE ${clauses.join(" AND ")}`, values.slice(0, clauses.length));
  res.json({ data: rows, page: Number(page), limit: Number(limit), total: Number(countRes.rows[0].count) });
});

router.get("/jobs/:jobId", async (req, res) => {
  const { jobId } = req.params;
  const jobRes = await pool.query("SELECT * FROM jobs WHERE id=$1", [jobId]);
  const job = jobRes.rows[0];
  if (!job) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Job not found" } });
  const executions = await pool.query("SELECT * FROM job_executions WHERE job_id=$1 ORDER BY started_at DESC", [jobId]);
  const logs = await pool.query("SELECT * FROM job_logs WHERE job_id=$1 ORDER BY ts DESC LIMIT 100", [jobId]);
  res.json({ ...job, executions: executions.rows, logs: logs.rows });
});

// Manually retry a dead/failed job.
router.post("/jobs/:jobId/retry", async (req, res) => {
  const { jobId } = req.params;
  const { rows } = await pool.query(
    `UPDATE jobs SET status='queued', attempts=0, run_at=now(), updated_at=now()
     WHERE id=$1 AND status IN ('dead','failed') RETURNING *`,
    [jobId]
  );
  if (!rows[0]) {
    return res.status(409).json({ error: { code: "NOT_RETRYABLE", message: "Job is not in a failed/dead state" } });
  }
  await pool.query("DELETE FROM dead_letter_queue WHERE job_id=$1", [jobId]);
  res.json(rows[0]);
});

module.exports = router;
