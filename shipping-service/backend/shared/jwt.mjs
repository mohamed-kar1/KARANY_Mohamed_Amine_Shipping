// Lab 9 (Q6) : validation locale du JWT, sans appeler Auth.
// Actif seulement si JWT_PUBLIC_KEY (PEM) ou JWT_PUBLIC_KEY_FILE est defini.
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const MAX_LIFETIME = 900; // 15 minutes
const ROLES = ["CUSTOMER", "ADMIN", "PARTNER"];

function loadKey() {
  const pem = process.env.JWT_PUBLIC_KEY?.replace(/\\n/g, "\n") ||
    (process.env.JWT_PUBLIC_KEY_FILE && readFileSync(process.env.JWT_PUBLIC_KEY_FILE, "utf8"));
  return pem ? createPublicKey(pem) : null;
}
const publicKey = loadKey();

export const jwtEnabled = () => publicKey !== null;

// Retourne les claims si le token est valide, sinon null (l'appelant repond 401).
export function verifyJwt(authorization) {
  try {
    const [, h, p, s] = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization || "");
    const parse = (x) => JSON.parse(Buffer.from(x, "base64url"));
    const header = parse(h);
    if (header.alg !== "RS256" || header.typ !== "JWT") return null;
    if (!verify("sha256", Buffer.from(h + "." + p), publicKey, Buffer.from(s, "base64url"))) return null;
    const c = parse(p);
    const now = Math.floor(Date.now() / 1000);
    if (
      c.iss !== "msoa-auth" || c.aud !== "msoa-api" ||
      typeof c.sub !== "string" || !c.sub || !c.jti ||
      !ROLES.includes(c.role) || typeof c.scope !== "string" ||
      !Number.isInteger(c.iat) || !Number.isInteger(c.exp) ||
      c.iat > now || c.exp <= now || c.exp - c.iat > MAX_LIFETIME
    ) return null;
    return c;
  } catch {
    return null;
  }
}
