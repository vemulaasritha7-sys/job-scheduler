require("dotenv").config();
const pool = require("./db/pool");

const HOSTNAME = process.env.WORKER_HOSTNAME || `worker-${process.pid}`;
const POLL_MS = Number(process.env.WORKER_POLL_MS || 1000);
const HEARTBEAT_MS = Number(process.env.WORKER_HEARTBEAT_MS || 5000);

let workerId = null;
let shuttingDown = false;
let activeJobs = 0;

// ---- Job handlers -----------------------------------------------------
// Register a handler per job "type". Add real handlers here (send-email,
// generate-report, etc). Unknown types fail immediately so they hit the
// retry/DLQ path rather than hanging.
const handlers = {
  "noop": async (payload) => ({ ok: true, echo: payload }),
  "sleep": async (payload) => {
    await new Promise(r => setTimeout(r, payload.ms || 1000));
    return { slept_ms: payload.ms || 1000 };
  },
  "fail-sometimes": async (payload) => {
    if (Math.random() < (payload.failRate ?? 0.5)) throw new Error("Simulated transient failure");
    return { ok: true };
  },
};

function backoffMs(strategy, attempt, baseDelayMs) {
  if (strategy === "fixed") return baseDelayMs;
  if (strategy === "linear") return baseDelayMs * attempt;
  return Math.round(baseDelayMs * Math.pow(2, attempt - 1)); // exponential
}

async function registerWorker() {
  const { rows } = await pool.query(
    "INSERT INTO workers (hostname, status) VALUES ($1,'online') RETURNING id",
    [HOSTNAME]
  );
  workerId = rows[0].id;
  console.log(`Worker registered: ${workerId} (${HOSTNAME})`);
}

async function heartbeat() {
  if (!workerId) return;
  await pool.query("UPDATE workers SET last_heartbeat_at=now(), status='online' WHERE id=$1", [workerId]);
  await pool.query("INSERT INTO worker_heartbeats (worker_id, active_jobs) VALUES ($1,$2)", [workerId, activeJobs]);
}

// ---- Atomic claim -------------------------------------------------------
// SELECT ... FOR UPDATE SKIP LOCKED is what makes this safe with N
// concurrent workers: two workers racing this query will never lock the
// same row, so a job can never be claimed twice.
async function claimJobs(limit) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT j.* FROM jobs j
       JOIN queues q ON q.id = j.queue_id
       WHERE j.status = 'queued' AND j.run_at <= now() AND q.is_paused = false
       ORDER BY j.priority DESC, j.run_at ASC
       LIMIT $1
       FOR UPDATE OF j SKIP LOCKED`,
      [limit]
    );
    if (rows.length) {
      const ids = rows.map(r => r.id);
      await client.query(
        `UPDATE jobs SET status='claimed', claimed_by=$1, updated_at=now() WHERE id = ANY($2::uuid[])`,
        [workerId, ids]
      );
    }
    await client.query("COMMIT");
    return rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function runJob(job) {
  activeJobs++;
  const attemptNo = job.attempts + 1;
  await pool.query("UPDATE jobs SET status='running', updated_at=now() WHERE id=$1", [job.id]);
  const execRes = await pool.query(
    `INSERT INTO job_executions (job_id, worker_id, attempt_no, status) VALUES ($1,$2,$3,'running') RETURNING id`,
    [job.id, workerId, attemptNo]
  );
  const executionId = execRes.rows[0].id;
  await log(job.id, executionId, "info", `Attempt ${attemptNo} started on ${HOSTNAME}`);

  try {
    const handler = handlers[job.type];
    if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);
    const result = await handler(job.payload);

    await pool.query(
      `UPDATE job_executions SET status='completed', finished_at=now(), result=$2 WHERE id=$1`,
      [executionId, result]
    );
    await pool.query(
      `UPDATE jobs SET status='completed', attempts=$2, updated_at=now() WHERE id=$1`,
      [job.id, attemptNo]
    );
    await log(job.id, executionId, "info", "Completed successfully");
  } catch (err) {
    await pool.query(
      `UPDATE job_executions SET status='failed', finished_at=now(), error=$2 WHERE id=$1`,
      [executionId, String(err.message || err)]
    );
    await handleFailure(job, attemptNo, executionId, err);
  } finally {
    activeJobs--;
  }
}

async function handleFailure(job, attemptNo, executionId, err) {
  const policyRes = await pool.query("SELECT * FROM retry_policies WHERE queue_id=$1", [job.queue_id]);
  const policy = policyRes.rows[0] || { strategy: "exponential", max_attempts: 5, base_delay_ms: 2000 };
  const maxAttempts = job.max_attempts ?? policy.max_attempts;

  if (attemptNo >= maxAttempts) {
    await pool.query(
      `UPDATE jobs SET status='dead', attempts=$2, updated_at=now() WHERE id=$1`,
      [job.id, attemptNo]
    );
    await pool.query(
      `INSERT INTO dead_letter_queue (job_id, queue_id, reason) VALUES ($1,$2,$3)`,
      [job.id, job.queue_id, String(err.message || err)]
    );
    await log(job.id, executionId, "error", `Exhausted ${maxAttempts} attempts — moved to Dead Letter Queue`);
    return;
  }

  const delay = backoffMs(policy.strategy, attemptNo, policy.base_delay_ms);
  await pool.query(
    `UPDATE jobs SET status='queued', attempts=$2, run_at=now() + ($3 || ' milliseconds')::interval, updated_at=now()
     WHERE id=$1`,
    [job.id, attemptNo, delay]
  );
  await log(job.id, executionId, "warn", `Attempt ${attemptNo} failed: ${err.message}. Retrying in ${delay}ms`);
}

async function log(jobId, executionId, level, message) {
  await pool.query(
    `INSERT INTO job_logs (job_id, execution_id, level, message) VALUES ($1,$2,$3,$4)`,
    [jobId, executionId, level, message]
  );
}

// ---- Main loop ------------------------------------------------------
const MAX_CONCURRENCY = 10;

async function pollLoop() {
  while (!shuttingDown) {
    try {
      const capacity = MAX_CONCURRENCY - activeJobs;
      if (capacity > 0) {
        const jobs = await claimJobs(capacity);
        jobs.forEach(job => runJob(job)); // fire-and-forget; tracked via activeJobs
      }
    } catch (err) {
      console.error("Poll loop error:", err.message);
    }
    await new Promise(r => setTimeout(r, POLL_MS));
  }
}

async function main() {
  await registerWorker();
  const hbTimer = setInterval(heartbeat, HEARTBEAT_MS);
  heartbeat();
  pollLoop();

  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}, shutting down gracefully...`);
    shuttingDown = true;
    clearInterval(hbTimer);
    // Wait for in-flight jobs to finish rather than killing them mid-execution.
    while (activeJobs > 0) {
      console.log(`Waiting for ${activeJobs} active job(s) to finish...`);
      await new Promise(r => setTimeout(r, 500));
    }
    if (workerId) await pool.query("UPDATE workers SET status='offline' WHERE id=$1", [workerId]);
    await pool.end();
    console.log("Shutdown complete.");
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch(err => {
  console.error("Worker failed to start:", err);
  process.exit(1);
});
