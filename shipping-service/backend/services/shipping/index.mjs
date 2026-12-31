import {
  serve,
  assert,
  fail,
  actor,
  own,
  call,
  requireInternal,
} from "../../shared/runtime.mjs";
import {
  initSchema,
  findByOrder,
  findById,
  listByUser,
  prepareShipment,
  cancelShipment,
  advanceShipment,
} from "./repository.mjs";
import { consumeShipments } from "./consumer.mjs";

await initSchema();

// Lab 4 : consommation asynchrone des demandes d'expedition (RabbitMQ).
if (process.env.RABBITMQ_ENABLED !== "false") void consumeShipments(prepareShipment);
serve("shipping", async (req, url, b) => {
  let p = url.pathname,
    m;
  if (
    (m = p.match(
      /^\/internal\/shipments\/([^/]+)\/(prepare|advance|cancel)$/,
    )) &&
    req.method === "POST"
  ) {
    requireInternal(req);
    if (m[2] === "prepare") {
      const existing = await findByOrder(m[1]);
      if (existing) return existing;
      assert(
        b.order?.status === "PAID" && b.order.id === m[1],
        "Order must be paid",
        409,
      );
      const s = await prepareShipment(b.order);
      assert(s, "Order cancelled before shipment preparation", 409);
      return s;
    }
    if (m[2] === "cancel") return cancelShipment(m[1]);
    return advanceShipment(m[1], b.status);
  }
  const user = await actor(req);
  // Lab 9 : politique appliquee quand l'identite vient d'un JWT valide.
  if (user.jwt) assert(user.role !== "PARTNER", "Partner denied", 403);
  if (p === "/api/shipments" && req.method === "GET")
    return listByUser(user.id);
  if (
    (m = p.match(/^\/api\/shipments\/order\/([^/]+)$/)) &&
    req.method === "GET"
  ) {
    own(user, await call("orders", "/api/orders/" + m[1]));
    const s = await findByOrder(m[1]);
    assert(s, "Shipment not found", 404);
    return s;
  }
  if (p === "/api/shipments" && req.method === "POST") {
    assert(typeof b.orderId === "string", "Order required");
    const order = own(user, await call("orders", "/api/orders/" + b.orderId));
    assert(
      b.address &&
        ["name", "address", "city"].every(
          (k) => b.address[k] === order.customer[k],
        ),
      "Address must match the order",
    );
    return call("orders", `/internal/orders/${b.orderId}/action`, "POST", {
      action: "PREPARE",
    });
  }
  if (
    (m = p.match(/^\/api\/shipments\/([^/]+)\/status$/)) &&
    req.method === "PATCH"
  ) {
    // Lab 9 : avec un JWT, seul ADMIN change le statut ; sans JWT, comportement inchange.
    if (user.jwt) assert(user.role === "ADMIN", "Administrator required", 403);
    const found = await findById(m[1]);
    let s = user.jwt ? (assert(found, "Not found", 404), found) : own(user, found);
    assert(
      ["SHIPPED", "IN_TRANSIT", "DELIVERED", "CANCELLED"].includes(b.status),
      "Invalid shipment status",
    );
    if (b.status === "CANCELLED") {
      await call("orders", `/internal/orders/${s.orderId}/action`, "POST", {
        action: "CANCEL",
      });
      return findById(s.id);
    }
    return call("orders", `/internal/orders/${s.orderId}/action`, "POST", {
      action: { SHIPPED: "SHIP", IN_TRANSIT: "TRANSIT", DELIVERED: "DELIVER" }[
        b.status
      ],
    });
  }
  fail(404, "Not found");
});
