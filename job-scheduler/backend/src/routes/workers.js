const express = require("express");
const pool = require("../db/pool");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth);

router.get("/workers", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.*,
       (SELECT active_jobs FROM worker_heartbeats hb WHERE hb.worker_id = w.id ORDER BY ts DESC LIMIT 1) AS active_jobs
     FROM workers w ORDER BY last_heartbeat_at DESC`
  );
  // A worker not heard from in >15s is shown as offline even if its DB row lags.
  const data = rows.map(w => ({
    ...w,
    status: (Date.now() - new Date(w.last_heartbeat_at).getTime() > 15000) ? "offline" : w.status
  }));
  res.json({ data });
});

router.get("/metrics", async (req, res) => {
  const statusCounts = await pool.query(
    `SELECT status, COUNT(*) FROM jobs GROUP BY status`
  );
  const dlqCount = await pool.query(`SELECT COUNT(*) FROM dead_letter_queue`);
  const throughput = await pool.query(
    `SELECT COUNT(*) FROM job_executions WHERE finished_at > now() - interval '1 hour' AND status='completed'`
  );
  res.json({
    statusCounts: Object.fromEntries(statusCounts.rows.map(r => [r.status, Number(r.count)])),
    deadLetterCount: Number(dlqCount.rows[0].count),
    completedLastHour: Number(throughput.rows[0].count),
  });
});

module.exports = router;
