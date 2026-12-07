// rides-api: riders request rides over a small REST API.
// K0.3 version: rides are kept in memory (Postgres and Redis come in K0.5).
// Uses only Node's built-in modules, so the only dependencies are build tools (TypeScript).

import http from "node:http";
import os from "node:os";
import { randomUUID } from "node:crypto";

type Point = { lat: number; lng: number };

type Ride = {
  id: string;
  riderId: string;
  pickup: Point;
  dropoff: Point;
  status: "requested";
  createdAt: string;
};

const SERVICE = "rides-api";
const PORT = Number(process.env.PORT ?? 3000);
const MAX_BODY_BYTES = 1_000_000;

const rides = new Map<string, Ride>();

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

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean); // "/rides/abc" -> ["rides", "abc"]

  // Health check: who answered, and as which user (handy for K0.3 and later for Kubernetes probes)
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, {
      status: "ok",
      service: SERVICE,
      hostname: os.hostname(),
      pid: process.pid,
      uid: process.getuid?.(),
    });
  }

  // List all rides
  if (req.method === "GET" && url.pathname === "/rides") {
    return send(res, 200, { rides: [...rides.values()] });
  }

  // Request a new ride
  if (req.method === "POST" && url.pathname === "/rides") {
    const body = (await readJson(req)) as Record<string, unknown>;
    if (typeof body.riderId !== "string" || body.riderId.length === 0) {
      return send(res, 400, { error: "riderId (string) is required" });
    }
    if (!isPoint(body.pickup) || !isPoint(body.dropoff)) {
      return send(res, 400, { error: "pickup and dropoff must be {lat, lng} numbers" });
    }
    const ride: Ride = {
      id: randomUUID(),
      riderId: body.riderId,
      pickup: body.pickup,
      dropoff: body.dropoff,
      status: "requested",
      createdAt: new Date().toISOString(),
    };
    rides.set(ride.id, ride);
    return send(res, 201, ride);
  }

  // Get one ride by id
  if (req.method === "GET" && parts.length === 2 && parts[0] === "rides") {
    const ride = rides.get(parts[1]);
    return ride ? send(res, 200, ride) : send(res, 404, { error: "ride not found" });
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

server.listen(PORT, () => {
  log({ msg: "listening", port: PORT, pid: process.pid, uid: process.getuid?.() });
});

// SIGTERM is what `docker stop` and Kubernetes send first (see K0.2).
// Stop accepting new requests, finish the current ones, then exit with code 0.
function shutdown(signal: string): void {
  log({ msg: "shutting down", signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref(); // give up after 10 s
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
