// Lab 8 Q7 : migre la base SQLite fournie (shipping.db) vers PostgreSQL.
// Usage : node scripts/migrate-sqlite-to-pg.mjs <chemin/vers/shipping.db>
import { DatabaseSync } from "node:sqlite";
import { pool, initSchema } from "../backend/services/shipping/repository.mjs";

const file = process.argv[2];
if (!file) {
  console.error("Usage : node scripts/migrate-sqlite-to-pg.mjs <chemin/vers/shipping.db>");
  process.exit(1);
}

const sqlite = new DatabaseSync(file, { readOnly: true });
const rows = sqlite.prepare("SELECT * FROM shipments").all();
sqlite.close();

await initSchema();
let inserted = 0;
for (const r of rows) {
  const res = await pool.query(
    `INSERT INTO shipments (id, order_id, recipient_name, address, city, tracking_number, status, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
    [r.id, r.order_id, r.recipient_name, r.address, r.city, r.tracking_number, r.status, r.created_at, r.updated_at],
  );
  inserted += res.rowCount;
}
const total = (await pool.query("SELECT count(*)::int AS n FROM shipments")).rows[0].n;
console.log(`SQLite : ${rows.length} ligne(s) lue(s), ${inserted} inseree(s). PostgreSQL : ${total} expedition(s) au total.`);
await pool.end();
