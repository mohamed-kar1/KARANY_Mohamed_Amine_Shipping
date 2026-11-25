// Consumer RabbitMQ du service Shipping (scenario 2 du Lab 4 : traitement fiable en arriere-plan).
// Queue : shipping_requests (durable). ACK manuel. Traitement idempotent.
import amqp from "amqplib";

const QUEUE = process.env.SHIPPING_QUEUE || "shipping_requests";
const DLQ = QUEUE + ".dead";
const log = (event, extra = {}) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), service: "shipping", event, ...extra }));

// Valide le contrat du message. Retourne la commande normalisee ou lance une erreur (message invalide).
export function parseShipmentRequest(raw) {
  let m;
  try {
    m = JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON");
  }
  const a = m.address;
  const ok =
    m.type === "ShipmentRequested" &&
    typeof m.messageId === "string" && m.messageId &&
    typeof m.orderId === "string" && m.orderId &&
    typeof m.userId === "string" && m.userId &&
    a && ["name", "address", "city"].every((k) => typeof a[k] === "string" && a[k]);
  if (!ok) throw new Error("Invalid ShipmentRequested contract");
  return { messageId: m.messageId, orderId: m.orderId, userId: m.userId, address: a };
}

// handle(request) = logique metier idempotente (cree l'expedition si elle n'existe pas deja).
export function startShippingConsumer(handle) {
  const url = process.env.RABBITMQ_URL || "amqp://guest:guest@127.0.0.1:5672";
  let stopped = false;

  async function connect() {
    try {
      const conn = await amqp.connect(url);
      const ch = await conn.createChannel();
      // Meme configuration que le producer : durable, non exclusive, sans auto-delete.
      await ch.assertQueue(DLQ, { durable: true });
      await ch.assertQueue(QUEUE, { durable: true });
      await ch.prefetch(1); // un message a la fois
      conn.on("error", (e) => log("rabbitmq_error", { error: e.message }));
      conn.on("close", () => {
        if (stopped) return;
        log("rabbitmq_disconnected");
        setTimeout(connect, 3000);
      });
      await ch.consume(
        QUEUE,
        async (msg) => {
          if (!msg) return;
          let req;
          try {
            req = parseShipmentRequest(msg.content.toString());
          } catch (e) {
            // Message invalide : inutile de le rejouer -> file des messages morts, puis ACK.
            log("message_rejected", { reason: e.message });
            ch.sendToQueue(DLQ, msg.content, { persistent: true });
            return ch.ack(msg);
          }
          try {
            const created = await handle(req);
            ch.ack(msg); // ACK seulement apres succes metier
            log("shipment_processed", { messageId: req.messageId, orderId: req.orderId, created });
          } catch (e) {
            // Erreur temporaire : le message retourne dans la queue (redelivery).
            log("processing_failed", { messageId: req.messageId, error: e.message });
            setTimeout(() => ch.nack(msg, false, true), 2000);
          }
        },
        { noAck: false }, // ACK manuel
      );
      log("consumer_ready", { queue: QUEUE });
    } catch (e) {
      // Le service Shipping reste utilisable en REST meme si RabbitMQ est absent.
      log("rabbitmq_unavailable", { error: e.message, retryInMs: 5000 });
      if (!stopped) setTimeout(connect, 5000);
    }
  }
  connect();
  return () => (stopped = true);
}
