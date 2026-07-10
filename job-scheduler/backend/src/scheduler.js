require("dotenv").config();
const parser = require("cron-parser");
const pool = require("./db/pool");

const POLL_MS = Number(process.env.SCHEDULER_POLL_MS || 15000);

// Locks due rows with FOR UPDATE SKIP LOCKED too, so you can safely run
// more than one scheduler instance without double-enqueuing a cron job.
async function tick() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM scheduled_jobs
       WHERE is_active = true AND next_run_at <= now()
       FOR UPDATE SKIP LOCKED`
    );

    for (const sched of rows) {
      await client.query(
        `INSERT INTO jobs (queue_id, type, payload, run_at) VALUES ($1,$2,$3, now())`,
        [sched.queue_id, sched.job_type, sched.payload_template]
      );
      const next = parser.parseExpression(sched.cron_expr).next().toISOString();
      await client.query(`UPDATE scheduled_jobs SET next_run_at=$2 WHERE id=$1`, [sched.id, next]);
      console.log(`Enqueued job from schedule "${sched.name}", next run at ${next}`);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Scheduler tick failed:", err.message);
  } finally {
    client.release();
  }
}

console.log(`Scheduler started, polling every ${POLL_MS}ms`);
setInterval(tick, POLL_MS);
tick();
