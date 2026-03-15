import { ApiError } from "./http.js";

const SIGNUP_TICKET_GRANT = 5;

function requireEnv(env, name) {
  const value = env[name];
  if (!value) {
    throw new ApiError(500, `${name} is not set`);
  }
  return value;
}

function getSupabaseUrl(env) {
  return env.SUPABASE_URL || env.VITE_SUPABASE_URL || "";
}

function getSupabaseAnonKey(env) {
  return env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || "";
}

function getSupabaseServiceRoleKey(env) {
  return env.SUPABASE_SERVICE_ROLE_KEY || "";
}

function supabaseEndpoint(env, path) {
  const url = getSupabaseUrl(env) || requireEnv(env, "SUPABASE_URL");
  return `${url}${path}`;
}

function serviceHeaders(env, extra = {}) {
  const serviceKey = getSupabaseServiceRoleKey(env) || requireEnv(env, "SUPABASE_SERVICE_ROLE_KEY");
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    ...extra
  };
}

async function parseBody(response) {
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    const text = await response.text();
    return text ? { message: text } : {};
  }
  return response.json().catch(() => ({}));
}

function extractErrorMessage(payload, fallback) {
  if (!payload) return fallback;
  return (
    payload.error_description ||
    payload.error ||
    payload.message ||
    payload.msg ||
    fallback
  );
}

async function supabaseAdminRequest(env, path, init = {}) {
  const response = await fetch(supabaseEndpoint(env, path), {
    ...init,
    headers: {
      ...serviceHeaders(env),
      ...(init.headers || {})
    }
  });

  const payload = await parseBody(response);
  if (!response.ok) {
    const message = extractErrorMessage(payload, `Supabase request failed (${response.status})`);
    throw new ApiError(500, message);
  }

  return payload;
}

function normalizeEmail(email) {
  const raw = String(email || "").trim().toLowerCase();
  const at = raw.indexOf("@");
  if (at < 1) return raw;

  let local = raw.slice(0, at);
  let domain = raw.slice(at + 1);

  if (!local || !domain) {
    return raw;
  }

  const plus = local.indexOf("+");
  if (plus >= 0) {
    local = local.slice(0, plus);
  }

  if (domain === "googlemail.com") {
    domain = "gmail.com";
  }

  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }

  return `${local}@${domain}`;
}

function makeUsageId(prefix = "usage") {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function requireAuthedUser(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const tokenMatch = authHeader.match(/Bearer\s+(.+)/i);
  if (!tokenMatch) {
    throw new ApiError(401, "ログインが必要です。");
  }

  const anonKey = getSupabaseAnonKey(env) || getSupabaseServiceRoleKey(env);
  if (!anonKey) {
    throw new ApiError(500, "SUPABASE_ANON_KEY is not set");
  }

  const response = await fetch(supabaseEndpoint(env, "/auth/v1/user"), {
    method: "GET",
    headers: {
      apikey: anonKey,
      Authorization: authHeader
    }
  });

  const payload = await parseBody(response);
  if (!response.ok) {
    throw new ApiError(401, "認証に失敗しました。");
  }

  if (!payload?.id || !payload?.email) {
    throw new ApiError(401, "ユーザー情報が取得できません。");
  }

  return {
    id: String(payload.id),
    email: String(payload.email)
  };
}

async function fetchTicketByUserId(env, userId) {
  const rows = await supabaseAdminRequest(
    env,
    `/rest/v1/user_tickets?select=id,email,user_id,tickets,normalized_email&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    { method: "GET" }
  );
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function fetchTicketByNormalizedEmail(env, normalizedEmail) {
  if (!normalizedEmail) return null;
  const rows = await supabaseAdminRequest(
    env,
    `/rest/v1/user_tickets?select=id,email,user_id,tickets,normalized_email&normalized_email=eq.${encodeURIComponent(normalizedEmail)}&limit=1`,
    { method: "GET" }
  );
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function fetchTicketByEmail(env, email) {
  if (!email) return null;
  const rows = await supabaseAdminRequest(
    env,
    `/rest/v1/user_tickets?select=id,email,user_id,tickets,normalized_email&email=eq.${encodeURIComponent(email)}&limit=1`,
    { method: "GET" }
  );
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function updateTicketOwner(env, ticketId, userId) {
  const rows = await supabaseAdminRequest(
    env,
    `/rest/v1/user_tickets?id=eq.${encodeURIComponent(ticketId)}`,
    {
      method: "PATCH",
      headers: {
        Prefer: "return=representation"
      },
      body: JSON.stringify({
        user_id: userId,
        updated_at: new Date().toISOString()
      })
    }
  );

  if (!Array.isArray(rows) || !rows.length) {
    throw new ApiError(500, "Failed to update ticket owner");
  }

  return rows[0];
}

async function createTicketRow(env, user, grant = SIGNUP_TICKET_GRANT) {
  const rows = await supabaseAdminRequest(env, "/rest/v1/user_tickets", {
    method: "POST",
    headers: {
      Prefer: "return=representation"
    },
    body: JSON.stringify({
      email: user.email,
      user_id: user.id,
      tickets: grant
    })
  });

  if (!Array.isArray(rows) || !rows.length) {
    throw new ApiError(500, "Failed to create ticket row");
  }

  return rows[0];
}


async function getOrCreateTicketRow(env, user) {
  let row = await fetchTicketByUserId(env, user.id);

  if (!row) {
    row = await fetchTicketByNormalizedEmail(env, normalizeEmail(user.email));
  }

  if (!row) {
    row = await fetchTicketByEmail(env, user.email);
  }

  if (row) {
    if (!row.user_id || row.user_id !== user.id) {
      row = await updateTicketOwner(env, row.id, user.id);
    }
    return row;
  }

  try {
    row = await createTicketRow(env, user, SIGNUP_TICKET_GRANT);
  } catch (_error) {
    row = await fetchTicketByNormalizedEmail(env, normalizeEmail(user.email));
    if (!row) {
      row = await fetchTicketByEmail(env, user.email);
    }
    if (!row) {
      throw _error;
    }
  }

  if (!row.user_id || row.user_id !== user.id) {
    row = await updateTicketOwner(env, row.id, user.id);
  }


  return row;
}

async function consumeTickets(env, user, ticketRow, cost, reason, metadata = {}) {
  const safeCost = Math.max(1, Math.floor(Number(cost) || 1));
  const usageId = makeUsageId("invader");

  const response = await fetch(supabaseEndpoint(env, "/rest/v1/rpc/consume_tickets"), {
    method: "POST",
    headers: serviceHeaders(env),
    body: JSON.stringify({
      p_ticket_id: ticketRow.id,
      p_usage_id: usageId,
      p_cost: safeCost,
      p_reason: reason,
      p_metadata: metadata
    })
  });

  const payload = await parseBody(response);
  if (!response.ok) {
    const message = extractErrorMessage(payload, "Failed to consume tickets");
    if (message.includes("INSUFFICIENT_TICKETS")) {
      throw new ApiError(402, "トークン不足です。購入後に再度お試しください。");
    }
    if (message.includes("INVALID")) {
      throw new ApiError(400, "無効なトークン消費リクエストです。");
    }
    throw new ApiError(500, message);
  }

  const result = Array.isArray(payload) ? payload[0] : payload;
  const ticketsLeft = Number(result?.tickets_left);

  return {
    usageId,
    ticketsLeft: Number.isFinite(ticketsLeft) ? ticketsLeft : null,
    alreadyConsumed: Boolean(result?.already_consumed)
  };
}

export {
  getSupabaseUrl,
  getSupabaseAnonKey,
  requireAuthedUser,
  getOrCreateTicketRow,
  consumeTickets,
  normalizeEmail,
  makeUsageId
};

