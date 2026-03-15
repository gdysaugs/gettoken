import { ApiError, respondError } from "../../_lib/http.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Stripe-Signature"
};

const SIGNATURE_TOLERANCE_SECONDS = 300;
const APP_TAG = "gettoken";

function webhookJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function requireEnv(env, name) {
  const value = env[name];
  if (!value) {
    throw new ApiError(500, `${name} is not set`);
  }
  return value;
}

function supabaseUrl(env, path) {
  return `${requireEnv(env, "SUPABASE_URL")}${path}`;
}

function serviceHeaders(env) {
  const key = requireEnv(env, "SUPABASE_SERVICE_ROLE_KEY");
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json"
  };
}

async function parseJsonSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractErrorMessage(payload, fallback) {
  if (!payload) return fallback;
  return payload.error_description || payload.error || payload.message || payload.msg || fallback;
}

function parseStripeSignature(signatureHeader) {
  const parts = String(signatureHeader || "")
    .split(",")
    .map((item) => item.trim());

  const timestampPart = parts.find((item) => item.startsWith("t="));
  const signatures = parts
    .filter((item) => item.startsWith("v1="))
    .map((item) => item.slice(3))
    .filter(Boolean);

  if (!timestampPart || signatures.length === 0) {
    return { timestamp: 0, signatures: [] };
  }

  return {
    timestamp: Number(timestampPart.slice(2)),
    signatures
  };
}

function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacSha256Hex(secret, payload) {
  const keyData = new TextEncoder().encode(secret);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signed = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(signed))
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyStripeSignature(body, signatureHeader, secret) {
  const { timestamp, signatures } = parseStripeSignature(signatureHeader);
  if (!Number.isFinite(timestamp) || !signatures.length) {
    return false;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }

  const expected = await hmacSha256Hex(secret, `${timestamp}.${body}`);
  return signatures.some((sig) => timingSafeEqualHex(sig, expected));
}

function extractGrantPayload(event) {
  if (!event || event.type !== "checkout.session.completed") {
    return null;
  }

  const session = event.data?.object || {};
  const metadata = session.metadata || {};

  if (String(metadata.app || "") !== APP_TAG) {
    return null;
  }

  const mode = String(session.mode || metadata.mode || "payment").toLowerCase();
  if (mode !== "payment") {
    return null;
  }

  const paymentStatus = String(session.payment_status || "").toLowerCase();
  if (paymentStatus && paymentStatus !== "paid") {
    return null;
  }

  const usageId = String(event.id || session.id || "").trim();
  const userId = String(metadata.user_id || session.client_reference_id || "").trim();
  const email = String(metadata.email || session.customer_details?.email || "").trim();
  const tickets = Number(metadata.tickets || 0);

  if (!usageId || !userId || !email) {
    throw new ApiError(400, "Missing checkout metadata");
  }

  if (!Number.isFinite(tickets) || tickets < 0) {
    throw new ApiError(400, "Invalid tickets metadata");
  }

  return {
    usageId,
    userId,
    email,
    tickets: Math.floor(tickets),
    sessionId: String(session.id || ""),
    planId: String(metadata.plan_id || ""),
    priceId: String(metadata.price_id || "")
  };
}

async function grantTickets(env, grant) {
  if (grant.tickets <= 0) {
    return { granted: 0, skipped: true, alreadyGranted: false };
  }

  const response = await fetch(supabaseUrl(env, "/rest/v1/rpc/grant_tickets"), {
    method: "POST",
    headers: serviceHeaders(env),
    body: JSON.stringify({
      p_usage_id: grant.usageId,
      p_user_id: grant.userId,
      p_email: grant.email,
      p_amount: grant.tickets,
      p_reason: "stripe_purchase",
      p_metadata: {
        source: "gettoken",
        mode: "payment",
        session_id: grant.sessionId || null,
        plan_id: grant.planId || null,
        price_id: grant.priceId || null,
        tickets: grant.tickets
      }
    })
  });

  const text = await response.text();
  const payload = await parseJsonSafe(text);

  if (!response.ok) {
    const message = extractErrorMessage(payload || text, `grant_tickets failed (${response.status})`);
    const normalized = String(message || "").toLowerCase();
    if (
      normalized.includes("already") ||
      normalized.includes("duplicate key") ||
      normalized.includes("ticket_events_usage_id_key")
    ) {
      return { granted: 0, alreadyGranted: true, skipped: false };
    }
    throw new ApiError(500, message);
  }

  const result = Array.isArray(payload) ? payload[0] : payload;
  const ticketsLeft = Number(result?.tickets_left);

  return {
    granted: grant.tickets,
    alreadyGranted: false,
    skipped: false,
    ticketsLeft: Number.isFinite(ticketsLeft) ? ticketsLeft : null
  };
}

export const onRequestOptions = () =>
  new Response(null, {
    status: 204,
    headers: CORS_HEADERS
  });

export async function onRequestPost(context) {
  try {
    const secret = requireEnv(context.env, "STRIPE_WEBHOOK_SECRET");
    const signatureHeader = context.request.headers.get("stripe-signature") || "";
    const body = await context.request.text();

    const valid = await verifyStripeSignature(body, signatureHeader, secret);
    if (!valid) {
      throw new ApiError(401, "Invalid signature");
    }

    const event = body ? JSON.parse(body) : null;
    const grantPayload = extractGrantPayload(event);

    if (!grantPayload) {
      return webhookJson({ received: true, ignored: true });
    }

    const ticketResult = await grantTickets(context.env, grantPayload);

    return webhookJson({
      received: true,
      granted: ticketResult.granted,
      skipped: ticketResult.skipped,
      duplicate: ticketResult.alreadyGranted,
      ticketsLeft: ticketResult.ticketsLeft ?? null
    });
  } catch (error) {
    return respondError(error);
  }
}