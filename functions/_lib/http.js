const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

export function onOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function respondError(error) {
  if (error instanceof ApiError) {
    const status = Number(error.status) || 500;
    if (status >= 500) {
      return json({ error: "Internal server error" }, status);
    }
    return json({ error: error.message }, status);
  }

  return json({ error: "Internal server error" }, 500);
}
