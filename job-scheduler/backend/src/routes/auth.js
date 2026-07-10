const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../db/pool");

const router = express.Router();

router.post("/signup", async (req, res) => {
  const { email, password, orgName } = req.body || {};
  if (!email || !password || !orgName) {
    return res.status(400).json({ error: { code: "VALIDATION", message: "email, password, orgName are required" } });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hash = await bcrypt.hash(password, 10);
    const userRes = await client.query(
      "INSERT INTO users (email, password_hash) VALUES ($1,$2) RETURNING id, email",
      [email, hash]
    );
    const user = userRes.rows[0];
    const orgRes = await client.query(
      "INSERT INTO organizations (name, owner_id) VALUES ($1,$2) RETURNING id, name",
      [orgName, user.id]
    );
    await client.query("COMMIT");
    const token = jwt.sign({ sub: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
    res.status(201).json({ token, user, organization: orgRes.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23505") {
      return res.status(409).json({ error: { code: "EMAIL_TAKEN", message: "Email already registered" } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Signup failed" } });
  } finally {
    client.release();
  }
});

router.post("/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: { code: "VALIDATION", message: "email and password are required" } });
  }
  const { rows } = await pool.query("SELECT id, email, password_hash FROM users WHERE email=$1", [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect" } });
  }
  const token = jwt.sign({ sub: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, user: { id: user.id, email: user.email } });
});

module.exports = router;
