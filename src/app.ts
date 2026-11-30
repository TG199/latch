import express from "express"
import type { Express, Request, Response, NextFunction } from "express";
import cors from "cors";
import { notFound } from "./http/errors.js";
import { healthRouter } from "./routes/health.routes.js";


export const app: Express  = express();

app.use("/health", healthRouter);

app.use((_req: Request, _res: Response, next: NextFunction): void => {
    next(notFound("No route found"));
});
