import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout } from "node:timers/promises";
import amqp from "amqplib";
import { pool, initSchema } from "../backend/services/shipping/repository.mjs";

// LAB4 · RabbitMQ · Shipping consumer. Only Shipping and RabbitMQ are needed.
const runId = Date.now().toString(36);
const key = "shipping-consumer-local-key-for-testing";
const port = 18086;
const queue = `msoa.shipping.test.${runId}`;
const order = (name) => `order-${name}-${runId}`;
const env = { INTERNAL_KEY: key, RABBITMQ_QUEUE: queue, PORT: String(port) };
const customer = { name: "Shipping Test", address: "123 Test Street", city: "Casablanca" };
let logs = "";
let child;
let connection;

const command = (orderId) => ({
  type: "shipment.prepare", version: 1, messageId: "payment-" + orderId,
  order: { id: orderId, userId: "user-test", status: "PAID", customer },
});

function start() {
  child = spawn(process.execPath, ["backend/services/shipping/index.mjs"], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => { logs += chunk; });
  }
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
}

async function request(path, { body, expected = 200 } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: path === "/health" ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Key": key },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(3500),
  });
  const json = await response.json();
  assert.equal(response.status, expected, JSON.stringify(json));
  return json;
}

// Lit PostgreSQL : uniquement les commandes de ce test (suffixe runId).
async function shipments() {
  const { rows } = await pool.query("SELECT * FROM shipments WHERE order_id LIKE $1", [`%-${runId}`]);
  return rows.map((r) => ({
    id: r.id, orderId: r.order_id, userId: r.user_id, status: r.status, trackingNumber: r.tracking_number,
    address: { name: r.recipient_name, address: r.address, city: r.city },
  }));
}

async function until(description, check) {
  let error;
  for (let i = 0; i < 80; i++) {
    try { return await check(); } catch (e) { error = e; }
    await setTimeout(250);
  }
  throw new Error(description, { cause: error });
}

try {
  await initSchema();
  connection = await amqp.connect(process.env.RABBITMQ_URL || "amqp://lab4:lab4-local@127.0.0.1:5672");
  const channel = await connection.createChannel();
  await channel.assertQueue(queue + ".dead", { durable: true });
  await channel.assertQueue(queue, {
    durable: true,
    deadLetterExchange: "",
    deadLetterRoutingKey: queue + ".dead",
  });
  const publish = (payload) => channel.sendToQueue(queue, Buffer.from(JSON.stringify(payload)), {
    persistent: true, contentType: "application/json",
  });
  const counts = async (name) => (await channel.checkQueue(name)).messageCount;

  // 1. Shipping is offline: the request waits in the durable queue.
  publish(command(order("a")));
  publish(command(order("a"))); // duplicate delivery of the same logical job
  await until("Requests were not retained by RabbitMQ", async () => assert.equal(await counts(queue), 2));
  console.log("PASS RabbitMQ retains shipment requests while Shipping is offline");

  // 2. Shipping starts: one shipment is created and the messages are acknowledged.
  start();
  await until("Shipping did not start", () => request("/health"));
  const first = await until("Shipping did not process the queued request", async () => {
    const found = (await shipments()).filter((s) => s.orderId === order("a"));
    assert.equal(found.length, 1);
    return found[0];
  });
  assert.equal(first.status, "PREPARING");
  assert.equal(first.userId, "user-test");
  assert.deepEqual(first.address, customer);
  assert.match(first.trackingNumber, /^MSOA-[0-9A-F]{8}$/);
  console.log("PASS Shipping creates a PREPARING shipment from the queued request");

  // 3. Cancellation before delivery, a malformed message, then a sentinel order.
  assert.deepEqual(await request(`/internal/shipments/${order("b")}/cancel`, { body: {} }), { success: true });
  publish(command(order("b")));
  channel.sendToQueue(queue, Buffer.from(JSON.stringify({ type: "shipment.prepare", version: 1 })), { persistent: true });
  publish(command(order("c")));
  await until("Sentinel request was not processed", async () => {
    assert.ok((await shipments()).some((s) => s.orderId === order("c")));
  });
  const stored = await shipments();
  assert.deepEqual(stored.map((s) => s.orderId).sort(), [order("a"), order("c")]);
  assert.equal(stored.find((s) => s.orderId === order("a")).id, first.id);
  console.log("PASS duplicate delivery creates one shipment and a cancelled order is not recreated");

  await until("Malformed request did not reach the dead-letter queue", async () =>
    assert.equal(await counts(queue + ".dead"), 1));
  console.log("PASS malformed request is moved to the dead-letter queue");

  // 4. Unacknowledged messages return to the queue when the consumer disconnects.
  await stop();
  await until("Messages were not acknowledged", async () => assert.equal(await counts(queue), 0));
  console.log("PASS every processed message was acknowledged");

  await channel.deleteQueue(queue);
  await channel.deleteQueue(queue + ".dead");
} catch (error) {
  console.error(logs, error);
  process.exitCode = 1;
} finally {
  if (connection) await connection.close().catch(() => {});
  await stop();
  await pool.query("DELETE FROM shipments WHERE order_id LIKE $1", [`%-${runId}`]).catch(() => {});
  await pool.query("DELETE FROM cancelled_orders WHERE order_id LIKE $1", [`%-${runId}`]).catch(() => {});
  await pool.end();
}
