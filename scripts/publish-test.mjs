// Simule le producer (Orders/Payments) : node scripts/publish-test.mjs <orderId> [userId] [messageId]
import amqp from "amqplib";
const [orderId = "order-101", userId = "user-1", messageId = "msg-" + Date.now()] = process.argv.slice(2);
const conn = await amqp.connect(process.env.RABBITMQ_URL || "amqp://guest:guest@127.0.0.1:5672");
const ch = await conn.createConfirmChannel();
await ch.assertQueue("shipping_requests", { durable: true });
ch.sendToQueue(
  "shipping_requests",
  Buffer.from(JSON.stringify({
    messageId, type: "ShipmentRequested", orderId, userId,
    address: { name: "Test Client", address: "12 rue des Fleurs", city: "Casablanca" },
    occurredAt: new Date().toISOString(),
  })),
  { persistent: true },
);
await ch.waitForConfirms();
console.log("published", messageId, orderId);
await conn.close();
