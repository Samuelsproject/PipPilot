import type { RequestHandler } from "express";

interface UserRateLimitOptions {
  scope: string;
  maxRequests: number;
  windowMs?: number;
  now?: () => number;
}

interface RateBucket {
  windowStartedAt: number;
  count: number;
}

const MAX_BUCKETS = 10_000;

export function createUserRateLimit({
  scope,
  maxRequests,
  windowMs = 60_000,
  now = Date.now,
}: UserRateLimitOptions): RequestHandler {
  const buckets = new Map<string, RateBucket>();
  let requestsSinceCleanup = 0;

  return (req, res, next): void => {
    const userId = req.membershipUser?.id;
    if (!userId) {
      res.status(401).json({
        code: "INVALID_TOKEN",
        error: "The authenticated workspace member could not be verified.",
      });
      return;
    }

    const currentTime = now();
    const key = `${scope}:${userId}`;
    let bucket = buckets.get(key);
    if (!bucket || currentTime - bucket.windowStartedAt >= windowMs) {
      bucket = { windowStartedAt: currentTime, count: 0 };
    }
    bucket.count += 1;
    buckets.delete(key);
    buckets.set(key, bucket);

    requestsSinceCleanup += 1;
    if (requestsSinceCleanup >= 128 || buckets.size > MAX_BUCKETS) {
      requestsSinceCleanup = 0;
      for (const [bucketKey, candidate] of buckets) {
        if (currentTime - candidate.windowStartedAt >= windowMs) {
          buckets.delete(bucketKey);
        }
      }
      while (buckets.size > MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
    }

    res.setHeader("RateLimit-Limit", String(maxRequests));
    res.setHeader(
      "RateLimit-Remaining",
      String(Math.max(0, maxRequests - bucket.count)),
    );
    if (bucket.count > maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((bucket.windowStartedAt + windowMs - currentTime) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        code: "REQUEST_RATE_LIMITED",
        error: "Too many requests. Please wait before trying again.",
        retryAfterSeconds,
      });
      return;
    }

    next();
  };
}
