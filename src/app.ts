import express from "express";
import type { Express, Request, Response, NextFunction } from "express";

import type { HealthChecks } from "./controllers/health.controllers.js";
import { errorHandler } from "./http/error-handler.js";
import { notFound } from "./http/errors.js";
import { CreatehealthRouter } from "./routes/health.routes.js";

export type AppDeps = {
    checks: HealthChecks;
    trustProxy: number;
};

export const createApp = ({ checks, trustProxy }: AppDeps): Express => {
    const app: Express = express();

    app.disable("x-powered-by");
    app.set("trust proxy", trustProxy);

    app.use("/health", createHealthRouter(checks));

    app.use((_req: Request, _res: Response, next: NextFunction): void => {
        next(notFound("No route found"));
    });

    app.use(errorHandler);

    return app;
}
