// Lab 9 (Q6, Q7) : test de la validation JWT locale de Shipping.
// Necessite PostgreSQL (DB_* dans .env). Ni RabbitMQ ni Auth ne sont necessaires.
import http from "node:http";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

const KEY = "cle_de_test_de_32_caracteres_minimum_ok";
const ORDER = "order-jwt-" + randomUUID().slice(0, 8);
const customer = { name: "Test", address: "1 rue du Test", city: "Casablanca" };
const dir = mkdtempSync(join(tmpdir(), "jwt-"));
const children = [];
let failed = 0;

const keys = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const good = keys();
const other = keys();
writeFileSync(join(dir, "public.pem"), good.publicKey.export({ type: "spki", format: "pem" }));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(sub, role, { key = good.privateKey, ttl = 900, iat, aud = "msoa-api", alg = "RS256" } = {}) {
  const now = iat ?? Math.floor(Date.now() / 1000);
  const data = b64({ alg, typ: "JWT" }) + "." +
    b64({ iss: "msoa-auth", aud, sub, role, scope: "", iat: now, exp: now + ttl, jti: randomUUID() });
  return data + "." + (alg === "none" ? "" : sign("sha256", Buffer.from(data), key).toString("base64url"));
}

function mock(handler) {
  return new Promise((resolve) => {
    const hits = { n: 0 };
    const server = http.createServer((req, res) => {
      hits.n++;
      res.setHeader("Content-Type", "application/json");
      handler(req, res);
    }).listen(0, "127.0.0.1", () => resolve({ server, hits, port: server.address().port }));
  });
}

async function start(env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["backend/services/shipping/index.mjs"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), INTERNAL_KEY: KEY, RABBITMQ_ENABLED: "false", ...env },
    stdio: "ignore",
  });
  children.push(child);
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return `http://127.0.0.1:${port}`; } catch {}
    await sleep(200);
  }
  throw new Error("Shipping did not start (PostgreSQL disponible ? DB_* dans .env)");
}

const call = async (base, method, path, auth, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + auth } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.status;
};
function check(name, got, want) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} -> ${got}${ok ? "" : " (attendu " + want + ")"}`);
}

const orders = await mock((req, res) => {
  if (req.method === "GET") return res.end(JSON.stringify({ id: ORDER, userId: "u1", status: "PAID", customer }));
  res.end(JSON.stringify({ id: ORDER, status: "SHIPPED" }));
});
const auth = await mock((req, res) => res.end(JSON.stringify({ id: "u1", role: "CUSTOMER" })));
const base = { ORDERS_URL: `http://127.0.0.1:${orders.port}`, AUTH_URL: `http://127.0.0.1:${auth.port}` };

try {
  // 1) Mode JWT : cle publique configuree.
  const url = await start({ ...base, JWT_PUBLIC_KEY_FILE: join(dir, "public.pem") });
  await fetch(`${url}/internal/shipments/${ORDER}/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Key": KEY },
    body: JSON.stringify({ order: { id: ORDER, userId: "u1", status: "PAID", customer } }),
  });
  const now = Math.floor(Date.now() / 1000);
  check("sans token", await call(url, "GET", "/api/shipments"), 401);
  check("signature invalide", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER", { key: other.privateKey })), 401);
  check("token expire", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER", { iat: now - 1000, ttl: 600 })), 401);
  check("audience incorrecte", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER", { aud: "autre" })), 401);
  check("duree > 15 min", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER", { ttl: 3600 })), 401);
  check("algorithme none", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER", { alg: "none" })), 401);
  check("role PARTNER", await call(url, "GET", "/api/shipments", token("accounting", "PARTNER")), 403);
  check("autre client", await call(url, "GET", `/api/shipments/order/${ORDER}`, token("u2", "CUSTOMER")), 403);
  check("proprietaire", await call(url, "GET", `/api/shipments/order/${ORDER}`, token("u1", "CUSTOMER")), 200);
  check("liste du client", await call(url, "GET", "/api/shipments", token("u1", "CUSTOMER")), 200);
  const found = await (await fetch(`${url}/api/shipments/order/${ORDER}`, { headers: { Authorization: "Bearer " + token("u1", "CUSTOMER") } })).json();
  check("PATCH par un client", await call(url, "PATCH", `/api/shipments/${found.id}/status`, token("u1", "CUSTOMER"), { status: "SHIPPED" }), 403);
  check("PATCH par ADMIN", await call(url, "PATCH", `/api/shipments/${found.id}/status`, token("admin-1", "ADMIN"), { status: "SHIPPED" }), 200);
  check("appels a Auth (mode JWT)", auth.hits.n, 0);

  // 2) Sans cle publique : comportement precedent (validation via Auth).
  const legacy = await start(base);
  const before = auth.hits.n;
  check("mode sans JWT (via Auth)", await call(legacy, "GET", "/api/shipments", "n-importe-quoi"), 200);
  check("Auth appele une fois", auth.hits.n - before, 1);
} catch (e) {
  failed++;
  console.error("ERREUR", e.message);
} finally {
  children.forEach((c) => c.kill());
  orders.server.close();
  auth.server.close();
  try {
    const pool = new pg.Pool({
      host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME || "shipping", user: process.env.DB_USER || "postgres", password: process.env.DB_PASSWORD,
    });
    await pool.query("DELETE FROM shipments WHERE order_id=$1", [ORDER]);
    await pool.end();
  } catch {}
  rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} echec(s)` : "\nTous les tests JWT passent");
  process.exit(failed ? 1 : 0);
}
