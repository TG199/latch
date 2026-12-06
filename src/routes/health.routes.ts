import express from "express";
import type { Router } from "express";

import {
  getLiveness,
  createReadinessHandler,
} from "../controllers/health.controllers.js";

import type { HealthChecks } from "../controllers/health.controllers.js";

export const createHealthRouter = (checks: HealthChecks): Router => {
  const router = express.Router();

  router.get("/live", getLiveness);
  router.get("/ready", createReadinessHandler(checks));

  return router;
};
