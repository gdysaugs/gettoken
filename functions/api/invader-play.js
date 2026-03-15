import { ApiError, json, onOptions, respondError } from "../_lib/http.js";
import { consumeTickets, getOrCreateTicketRow, requireAuthedUser } from "../_lib/supabase.js";

export const onRequestOptions = async () => onOptions();

export const onRequestPost = async ({ request, env }) => {
  try {
    const user = await requireAuthedUser(request, env);

    let body = {};
    try {
      body = await request.json();
    } catch (_error) {
      body = {};
    }

    const cost = Math.max(1, Math.floor(Number(body.cost) || 1));
    if (!Number.isFinite(cost) || cost < 1) {
      throw new ApiError(400, "cost must be >= 1");
    }

    const row = await getOrCreateTicketRow(env, user);
    const result = await consumeTickets(env, user, row, cost, "invader_play", {
      source: "gettoken",
      game: "invader"
    });

    const fallbackLeft = Math.max(0, Number(row?.tickets || 0) - cost);

    return json({
      ok: true,
      usageId: result.usageId,
      ticketsLeft: result.ticketsLeft == null ? fallbackLeft : result.ticketsLeft,
      alreadyConsumed: result.alreadyConsumed
    });
  } catch (error) {
    return respondError(error);
  }
};
