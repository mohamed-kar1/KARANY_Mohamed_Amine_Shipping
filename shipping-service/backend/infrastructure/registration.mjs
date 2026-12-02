import { randomUUID } from "node:crypto";

export function registerService(name, port, internalKey) {
  const registry = process.env.REGISTRY_URL;
  if (!registry) return async () => {};

  const instanceId = process.env.INSTANCE_ID || `${name}:${port}`;
  const leaseId = randomUUID();
  const host = process.env.ADVERTISE_HOST || "127.0.0.1";
  const base = registry + "/registry/services";
  const instance = base + "/" + encodeURIComponent(name) + "/" + encodeURIComponent(instanceId);
  const headers = {
    "Content-Type": "application/json",
    "X-Internal-Key": internalKey,
    "X-Lease-Id": leaseId,
  };
  const send = (url, method, payload) => fetch(url, {
    method,
    headers,
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(1500),
  });

  let leaseMs = 9000;
  let registered = false;
  let timer;
  let active;
  let stopped = false;
  let warned = false;

  async function refresh() {
    try {
      if (registered) {
        const result = await send(instance, "PUT");
        if (result.status === 409) {
          console.warn(`${instanceId} registration superseded`);
          stopped = true;
          return;
        }
        if (result.status === 404) registered = false;
        else if (!result.ok) throw new Error("HTTP " + result.status);
      }
      if (!registered) {
        const result = await send(base, "POST", { name, instanceId, leaseId, host, port });
        if (!result.ok) throw new Error("HTTP " + result.status);
        const lease = await result.json();
        leaseMs = lease.leaseMs;
        registered = true;
        console.log(`${instanceId} registered at ${lease.origin}`);
      }
      warned = false;
    } catch (error) {
      if (!warned) console.warn(`${instanceId} registry unavailable: ${error.message}`);
      warned = true;
    } finally {
      if (!stopped) timer = setTimeout(run, Math.min(3000, Math.floor(leaseMs / 3))).unref();
    }
  }

  function run() {
    active = refresh();
  }

  run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
    if (registered) await send(instance, "DELETE").catch(() => {});
  };
}
