const express = require("express");
const pool = require("../db/pool");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth);

// Every project belongs to an org owned by the caller (kept simple:
// one implicit org per user, looked up by owner_id).
async function getOrCreateOrgId(userId) {
  const { rows } = await pool.query("SELECT id FROM organizations WHERE owner_id=$1 LIMIT 1", [userId]);
  if (rows[0]) return rows[0].id;
  const created = await pool.query(
    "INSERT INTO organizations (name, owner_id) VALUES ($1,$2) RETURNING id",
    ["Default Org", userId]
  );
  return created.rows[0].id;
}

router.post("/", async (req, res) => {
  const { name } = req.body || {};
  if (!name) return res.status(400).json({ error: { code: "VALIDATION", message: "name is required" } });
  const orgId = await getOrCreateOrgId(req.user.sub);
  const { rows } = await pool.query(
    "INSERT INTO projects (org_id, name) VALUES ($1,$2) RETURNING id, name, api_key, created_at",
    [orgId, name]
  );
  res.status(201).json(rows[0]);
});

router.get("/", async (req, res) => {
  const orgId = await getOrCreateOrgId(req.user.sub);
  const { rows } = await pool.query(
    "SELECT id, name, api_key, created_at FROM projects WHERE org_id=$1 ORDER BY created_at DESC",
    [orgId]
  );
  res.json({ data: rows });
});

module.exports = router;
