require("dotenv").config();
const bcrypt = require("bcryptjs");
const pool = require("./pool");

async function seed() {
  const hash = await bcrypt.hash("demo1234", 10);
  const user = await pool.query(
    `INSERT INTO users (email, password_hash) VALUES ('demo@example.com',$1)
     ON CONFLICT (email) DO UPDATE SET email=EXCLUDED.email RETURNING id`,
    [hash]
  );
  const org = await pool.query(
    `INSERT INTO organizations (name, owner_id) VALUES ('Demo Org',$1) RETURNING id`,
    [user.rows[0].id]
  );
  const project = await pool.query(
    `INSERT INTO projects (org_id, name) VALUES ($1,'Demo Project') RETURNING id`,
    [org.rows[0].id]
  );
  const queue = await pool.query(
    `INSERT INTO queues (project_id, name, priority, concurrency_limit) VALUES ($1,'default',0,5) RETURNING id`,
    [project.rows[0].id]
  );
  await pool.query(
    `INSERT INTO retry_policies (queue_id, strategy, max_attempts, base_delay_ms) VALUES ($1,'exponential',5,1000)`,
    [queue.rows[0].id]
  );
  for (let i = 0; i < 8; i++) {
    await pool.query(
      `INSERT INTO jobs (queue_id, type, payload) VALUES ($1,'fail-sometimes',$2)`,
      [queue.rows[0].id, { failRate: 0.4, i }]
    );
  }
  console.log("Seed complete. Login with demo@example.com / demo1234");
  console.log("Queue ID:", queue.rows[0].id);
  await pool.end();
}

seed().catch(err => { console.error(err); process.exit(1); });
