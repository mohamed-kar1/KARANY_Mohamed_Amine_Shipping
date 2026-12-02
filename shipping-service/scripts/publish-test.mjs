// Simule le producer (Payments) : node scripts/publish-test.mjs <orderId> [userId] [messageId]
// Meme file et meme contrat que backend/communication/rabbitmq.mjs du depot de Mask.
import amqp from "amqplib";
const queue = process.env.RABBITMQ_QUEUE || "msoa.shipping.prepare.v1";
const [orderId = "order-101", userId = "user-1", messageId = "payment-" + Date.now()] = process.argv.slice(2);
const conn = await amqp.connect(process.env.RABBITMQ_URL || "amqp://lab4:lab4-local@127.0.0.1:5672");
const ch = await conn.createConfirmChannel();
// Meme declaration que le consumer : sinon RabbitMQ refuse (arguments differents).
await ch.assertQueue(queue + ".dead", { durable: true });
await ch.assertQueue(queue, { durable: true, deadLetterExchange: "", deadLetterRoutingKey: queue + ".dead" });
// INVALID=1 publie un message qui ne respecte pas le contrat (il doit finir dans la file .dead).
const message = process.env.INVALID === "1"
  ? { type: "shipment.prepare", version: 1 }
  : {
      type: "shipment.prepare", version: 1, messageId,
      order: {
        id: orderId, userId, status: "PAID",
        customer: { name: "Test Client", address: "12 rue des Fleurs", city: "Casablanca" },
      },
    };
ch.sendToQueue(queue, Buffer.from(JSON.stringify(message)), {
  persistent: true, contentType: "application/json", messageId,
});
await ch.waitForConfirms();
console.log("published", messageId, orderId);
await conn.close();
