const express = require("express");
const pool = require("../db/pool");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth);

router.post("/projects/:projectId/queues", async (req, res) => {
  const { projectId } = req.params;
  const { name, priority = 0, concurrencyLimit = 5, retryStrategy = "exponential", maxAttempts = 5, baseDelayMs = 2000 } = req.body || {};
  if (!name) return res.status(400).json({ error: { code: "VALIDATION", message: "name is required" } });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const q = await client.query(
      `INSERT INTO queues (project_id, name, priority, concurrency_limit)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [projectId, name, priority, concurrencyLimit]
    );
    await client.query(
      `INSERT INTO retry_policies (queue_id, strategy, max_attempts, base_delay_ms)
       VALUES ($1,$2,$3,$4)`,
      [q.rows[0].id, retryStrategy, maxAttempts, baseDelayMs]
    );
    await client.query("COMMIT");
    res.status(201).json(q.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "DUPLICATE_QUEUE", message: "Queue name already exists in this project" } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Could not create queue" } });
  } finally {
    client.release();
  }
});

router.get("/projects/:projectId/queues", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT q.*, rp.strategy, rp.max_attempts, rp.base_delay_ms,
       (SELECT COUNT(*) FROM jobs j WHERE j.queue_id=q.id AND j.status IN ('queued','scheduled')) AS backlog,
       (SELECT COUNT(*) FROM jobs j WHERE j.queue_id=q.id AND j.status='running') AS running_count
     FROM queues q
     LEFT JOIN retry_policies rp ON rp.queue_id = q.id
     WHERE q.project_id=$1
     ORDER BY q.priority DESC, q.created_at DESC`,
    [req.params.projectId]
  );
  res.json({ data: rows });
});

router.patch("/queues/:queueId", async (req, res) => {
  const { queueId } = req.params;
  const { priority, concurrencyLimit, isPaused } = req.body || {};
  const fields = [];
  const values = [];
  let i = 1;
  if (priority !== undefined) { fields.push(`priority=$${i++}`); values.push(priority); }
  if (concurrencyLimit !== undefined) { fields.push(`concurrency_limit=$${i++}`); values.push(concurrencyLimit); }
  if (isPaused !== undefined) { fields.push(`is_paused=$${i++}`); values.push(isPaused); }
  if (!fields.length) return res.status(400).json({ error: { code: "VALIDATION", message: "No updatable fields provided" } });
  values.push(queueId);
  const { rows } = await pool.query(`UPDATE queues SET ${fields.join(", ")} WHERE id=$${i} RETURNING *`, values);
  if (!rows[0]) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Queue not found" } });
  res.json(rows[0]);
});

module.exports = router;
