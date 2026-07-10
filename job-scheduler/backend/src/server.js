require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/auth");
const projectRoutes = require("./routes/projects");
const queueRoutes = require("./routes/queues");
const jobRoutes = require("./routes/jobs");
const workerRoutes = require("./routes/workers");

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (req, res) => res.json({ ok: true }));

// Serve the static dashboard.
app.use(express.static(path.join(__dirname, "..", "..", "frontend", "public")));

app.use("/auth", authRoutes);
app.use("/projects", projectRoutes);
app.use("/", queueRoutes);   // /projects/:id/queues, /queues/:id
app.use("/", jobRoutes);     // /queues/:id/jobs, /jobs/:id
app.use("/", workerRoutes);  // /workers, /metrics

// Centralized error handler for anything that throws synchronously/async-unhandled.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`API server listening on :${PORT}`));
