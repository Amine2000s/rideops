// rides-api: riders request rides over a small REST API.
// K0.5b: rides are stored in Postgres, and each new ride is put on a Redis
// queue ("rides:queue") for the dispatch worker to pick up.

import http from "node:http";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createClient } from "redis";

type Point = { lat: number; lng: number };

type Ride = {
  id: string;
  riderId: string;
  pickup: Point;
  dropoff: Point;
  status: string; // requested -> assigned (by dispatch) or no_driver
  driverId: string | null;
  createdAt: string;
  assignedAt: string | null;
};

const SERVICE = "rides-api";
const PORT = Number(process.env.PORT ?? 3000);
const MAX_BODY_BYTES = 1_000_000;
const QUEUE = "rides:queue";

// Both addresses come from compose.yaml: the host names are service names
const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;
if (!DATABASE_URL || !REDIS_URL) {
  console.error("DATABASE_URL and REDIS_URL must be set");
  process.exit(1);
}

// A pool keeps a few open connections to Postgres and reuses them
const db = new Pool({ connectionString: DATABASE_URL, max: 5 });
const redis = createClient({ url: REDIS_URL });

// One JSON object per line on stdout: easy to read with `docker logs`,
// and easy for a log shipper (K5) to parse.
function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), service: SERVICE, ...fields }));
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function isPoint(value: unknown): value is Point {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.lat === "number" && p.lat >= -90 && p.lat <= 90 &&
    typeof p.lng === "number" && p.lng >= -180 && p.lng <= 180
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class BadRequest extends Error {}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BadRequest("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new BadRequest("body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

// Create the table the first time (a tiny "migration"; real projects use a migration tool)
async function createSchema(): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS rides (
      id          uuid PRIMARY KEY,
      rider_id    text NOT NULL,
      pickup_lat  double precision NOT NULL,
      pickup_lng  double precision NOT NULL,
      dropoff_lat double precision NOT NULL,
      dropoff_lng double precision NOT NULL,
      status      text NOT NULL DEFAULT 'requested',
      driver_id   text,
      created_at  timestamptz NOT NULL DEFAULT now(),
      assigned_at timestamptz
    )`);
}

// A database row (snake_case columns) -> the JSON shape the API returns
function toRide(row: Record<string, any>): Ride {
  return {
    id: row.id,
    riderId: row.rider_id,
    pickup: { lat: row.pickup_lat, lng: row.pickup_lng },
    dropoff: { lat: row.dropoff_lat, lng: row.dropoff_lng },
    status: row.status,
    driverId: row.driver_id,
    createdAt: row.created_at.toISOString(),
    assignedAt: row.assigned_at ? row.assigned_at.toISOString() : null,
  };
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean); // "/rides/abc" -> ["rides", "abc"]

  // Health check: also says whether Postgres and Redis answer (503 if not)
  if (req.method === "GET" && url.pathname === "/health") {
    const postgres = await db.query("SELECT 1").then(() => "up", () => "down");
    const redisState = await redis.ping().then(() => "up", () => "down");
    const ok = postgres === "up" && redisState === "up";
    return send(res, ok ? 200 : 503, {
      status: ok ? "ok" : "degraded",
      service: SERVICE,
      hostname: os.hostname(),
      pid: process.pid,
      uid: process.getuid?.(),
      postgres,
      redis: redisState,
    });
  }

  // The 100 most recent rides
  if (req.method === "GET" && url.pathname === "/rides") {
    const { rows } = await db.query("SELECT * FROM rides ORDER BY created_at DESC LIMIT 100");
    return send(res, 200, { rides: rows.map(toRide) });
  }

  // Request a new ride: save it in Postgres, then queue it for dispatch
  if (req.method === "POST" && url.pathname === "/rides") {
    const body = (await readJson(req)) as Record<string, unknown>;
    if (typeof body.riderId !== "string" || body.riderId.length === 0) {
      return send(res, 400, { error: "riderId (string) is required" });
    }
    if (!isPoint(body.pickup) || !isPoint(body.dropoff)) {
      return send(res, 400, { error: "pickup and dropoff must be {lat, lng} numbers" });
    }
    const { rows } = await db.query(
      `INSERT INTO rides (id, rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [randomUUID(), body.riderId, body.pickup.lat, body.pickup.lng, body.dropoff.lat, body.dropoff.lng],
    );
    const ride = toRide(rows[0]);
    // LPUSH adds to the left of the list; dispatch takes from the right (BRPOP): first in, first out
    await redis.lPush(QUEUE, JSON.stringify({ id: ride.id, pickup: ride.pickup }));
    log({ msg: "ride queued", rideId: ride.id });
    return send(res, 201, ride);
  }

  // Get one ride by id
  if (req.method === "GET" && parts.length === 2 && parts[0] === "rides") {
    if (!UUID_RE.test(parts[1])) return send(res, 404, { error: "ride not found" });
    const { rows } = await db.query("SELECT * FROM rides WHERE id = $1", [parts[1]]);
    return rows.length ? send(res, 200, toRide(rows[0])) : send(res, 404, { error: "ride not found" });
  }

  return send(res, 404, { error: "not found" });
}

const server = http.createServer((req, res) => {
  const start = Date.now();
  res.on("finish", () => {
    log({ method: req.method, path: req.url, status: res.statusCode, ms: Date.now() - start });
  });
  handle(req, res).catch((err: unknown) => {
    if (err instanceof BadRequest) return send(res, 400, { error: err.message });
    log({ level: "error", error: String(err) });
    if (!res.headersSent) send(res, 500, { error: "internal error" });
  });
});

async function main(): Promise<void> {
  redis.on("error", (err) => log({ level: "error", msg: "redis error", error: String(err) }));
  await redis.connect();
  await createSchema();
  server.listen(PORT, () => {
    log({ msg: "listening", port: PORT, pid: process.pid, uid: process.getuid?.() });
  });
}

// SIGTERM is what `docker stop` and Kubernetes send first (see K0.2).
// Stop accepting new requests, finish the current ones, close the
// database and Redis connections, then exit with code 0.
function shutdown(signal: string): void {
  log({ msg: "shutting down", signal });
  server.close(async () => {
    await Promise.allSettled([db.end(), redis.quit()]);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref(); // give up after 10 s
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

main().catch((err: unknown) => {
  log({ level: "error", msg: "startup failed", error: String(err) });
  process.exit(1);
});
