import express from "express";
import cors from "cors";
import recordingRoutes from "./routes/recordingRoutes.js";

const app = express();
// CLIENT_URL can hold several origins separated by commas (no trailing slash needed)
const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      // Allow non-browser tools (no origin) and listed origins
      const clean = origin ? origin.replace(/\/+$/, "") : "";

      // Also allow this project's Vercel preview/deployment URLs
      // (e.g. https://learn-tube-xxxx-yourname-projects.vercel.app)
      const isVercelDeploy = /^https:\/\/learn-tube[a-z0-9-]*\.vercel\.app$/i.test(clean);

      if (!origin || allowedOrigins.includes(clean) || isVercelDeploy) {
        return cb(null, true);
      }
      return cb(new Error(`CORS blocked: ${origin}`));
    }
  })
);
app.use(express.json({ limit: "2mb" }));
app.get("/health", (req, res) => res.json({ ok: true, version: "6.0.0", ai: Boolean(process.env.GEMINI_API_KEY), provider: "Google Gemini" }));
app.use("/api", recordingRoutes);
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ message: err.message || "Server error" }); });
export default app;