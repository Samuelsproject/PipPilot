// @vitest-environment node
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createUserRateLimit } from "../src/middlewares/user-rate-limit";

describe("per-user endpoint rate limiting", () => {
  it("accepts authenticated members and shares one limiter across outcome endpoints", async () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as typeof req & { membershipUser?: { id: string } }).membershipUser = { id: "member-1" };
      next();
    });
    const shared = createUserRateLimit({ scope: "outcomes", maxRequests: 1, now: () => 1_000 });
    app.get("/events", shared, (_req, res) => res.sendStatus(200));
    app.get("/stats", shared, (_req, res) => res.sendStatus(200));

    expect((await request(app).get("/events")).status).toBe(200);
    const limited = await request(app).get("/stats");
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("rejects a request without an authenticated membership user", async () => {
    const app = express();
    app.get("/signals", createUserRateLimit({ scope: "signals", maxRequests: 10 }), (_req, res) => res.sendStatus(200));
    const response = await request(app).get("/signals");
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("INVALID_TOKEN");
  });
});
