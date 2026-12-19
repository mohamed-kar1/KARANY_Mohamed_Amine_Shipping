// Lab 8 : couche d'acces aux donnees de Shipping (PostgreSQL via "pg").
// Remplace SQLite (node:sqlite). Les routes et les reponses JSON restent identiques.
import pg from "pg";
import { assert, id, now } from "../../shared/runtime.mjs";

// Connexion externalisee (H8 etape 5) : aucune valeur secrete dans le code ni dans l'image.
const { DB_HOST = "127.0.0.1", DB_PORT = "5432", DB_NAME = "shipping", DB_USER = "postgres", DB_PASSWORD } = process.env;
if (!DB_PASSWORD) throw new Error("Set DB_PASSWORD (voir .env.example)");
export const pool = new pg.Pool({
  host: DB_HOST,
  port: Number(DB_PORT),
  database: DB_NAME,
  user: DB_USER,
  password: DB_PASSWORD,
});
// Base redemarree ou indisponible : on journalise au lieu de faire planter le service (le pool se reconnecte).
pool.on("error", (e) => console.error("PostgreSQL pool error:", e.message));

// Schema repris de shipping/schema.sql (SQLite du prof), + user_id (proprietaire) et cancelled_orders.
export const schema = `
CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  user_id TEXT,
  recipient_name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  tracking_number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('PREPARING','SHIPPED','IN_TRANSIT','DELIVERED','CANCELLED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cancelled_orders (order_id TEXT PRIMARY KEY);
`;

export async function initSchema() {
  // Verrou : evite un conflit si plusieurs replicas demarrent en meme temps.
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(8086)");
    await c.query(schema);
    await c.query("SELECT pg_advisory_unlock(8086)");
  } finally {
    c.release();
  }
}

// Ligne SQL -> objet JSON de l'API (meme forme qu'avant la migration).
const toShipment = (r) =>
  r && {
    id: r.id,
    orderId: r.order_id,
    userId: r.user_id,
    address: { name: r.recipient_name, address: r.address, city: r.city },
    trackingNumber: r.tracking_number,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };

async function tx(orderId, fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // Serialise les operations sur une meme commande (prepare / cancel / advance).
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [orderId]);
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const one = async (c, sql, params) => toShipment((await c.query(sql, params)).rows[0]);

export const findByOrder = (orderId) =>
  one(pool, "SELECT * FROM shipments WHERE order_id=$1", [orderId]);
export const findById = (shipmentId) =>
  one(pool, "SELECT * FROM shipments WHERE id=$1", [shipmentId]);
export const listByUser = async (userId) =>
  (await pool.query("SELECT * FROM shipments WHERE user_id=$1 ORDER BY created_at", [userId])).rows.map(toShipment);

// Idempotent : utilisee par le consumer RabbitMQ et par la route interne /prepare.
export const prepareShipment = (order) =>
  tx(order.id, async (c) => {
    const existing = await one(c, "SELECT * FROM shipments WHERE order_id=$1", [order.id]);
    if (existing) return existing;
    const cancelled = await c.query("SELECT 1 FROM cancelled_orders WHERE order_id=$1", [order.id]);
    if (cancelled.rowCount) return null;
    const t = now();
    return one(
      c,
      `INSERT INTO shipments (id, order_id, user_id, recipient_name, address, city, tracking_number, status, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PREPARING',$8,$8) RETURNING *`,
      [
        id(), order.id, order.userId, order.customer.name, order.customer.address, order.customer.city,
        "MSOA-" + id().slice(0, 8).toUpperCase(), t,
      ],
    );
  });

const setStatus = (c, shipmentId, status) =>
  one(c, "UPDATE shipments SET status=$2, updated_at=$3 WHERE id=$1 RETURNING *", [shipmentId, status, now()]);

// Compensation (Saga) : annule l'expedition, ou memorise l'annulation si elle n'existe pas encore.
export const cancelShipment = (orderId) =>
  tx(orderId, async (c) => {
    const s = await one(c, "SELECT * FROM shipments WHERE order_id=$1", [orderId]);
    if (!s) {
      await c.query("INSERT INTO cancelled_orders VALUES ($1) ON CONFLICT DO NOTHING", [orderId]);
      return { success: true };
    }
    if (s.status === "CANCELLED") return s;
    assert(s.status === "PREPARING", "Order already shipped", 409);
    return setStatus(c, s.id, "CANCELLED");
  });

const next = { PREPARING: "SHIPPED", SHIPPED: "IN_TRANSIT", IN_TRANSIT: "DELIVERED" };
export const advanceShipment = (orderId, status) =>
  tx(orderId, async (c) => {
    const s = await one(c, "SELECT * FROM shipments WHERE order_id=$1", [orderId]);
    assert(s, "Shipment not found", 404);
    if (s.status === status) return s;
    assert(next[s.status] === status, "Invalid shipment transition", 409);
    return setStatus(c, s.id, status);
  });
