import { json, onOptions, respondError } from "../_lib/http.js";
import { getOrCreateTicketRow, requireAuthedUser } from "../_lib/supabase.js";

export const onRequestOptions = async () => onOptions();

export const onRequestGet = async ({ request, env }) => {
  try {
    const user = await requireAuthedUser(request, env);
    const row = await getOrCreateTicketRow(env, user);

    return json({
      tickets: Number(row?.tickets || 0),
      email: user.email
    });
  } catch (error) {
    return respondError(error);
  }
};
