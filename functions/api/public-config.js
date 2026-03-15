import { ApiError, json, onOptions, respondError } from "../_lib/http.js";
import { getSupabaseAnonKey, getSupabaseUrl } from "../_lib/supabase.js";

export const onRequestOptions = async () => onOptions();

export const onRequestGet = async ({ env }) => {
  try {
    const supabaseUrl = getSupabaseUrl(env);
    const supabaseAnonKey = getSupabaseAnonKey(env);

    if (!supabaseUrl || !supabaseAnonKey) {
      throw new ApiError(500, "SUPABASE_URL / SUPABASE_ANON_KEY が未設定です。");
    }

    return json({
      supabaseUrl,
      supabaseAnonKey
    });
  } catch (error) {
    return respondError(error);
  }
};
