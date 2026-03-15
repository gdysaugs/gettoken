import { ApiError, json, onOptions, respondError } from "../../_lib/http.js";
import { getOrCreateTicketRow, requireAuthedUser } from "../../_lib/supabase.js";

const APP_TAG = "gettoken";

const PLAN_CONFIG = Object.freeze([
  {
    id: "pack_500",
    label: "500 JPY / 30 tokens",
    amountYen: 500,
    tickets: 30,
    mode: "payment",
    priceId: "price_1TB7mYAgotpEK374Wf74H2BW"
  },
  {
    id: "pack_1000",
    label: "1000 JPY / 65 tokens",
    amountYen: 1000,
    tickets: 65,
    mode: "payment",
    priceId: "price_1TB7mmAgotpEK374EMQXiKaj"
  },
  {
    id: "pack_2000",
    label: "2000 JPY / 140 tokens",
    amountYen: 2000,
    tickets: 140,
    mode: "payment",
    priceId: "price_1TB7n3AgotpEK374Sh8wkn0S"
  },
  {
    id: "pack_5000",
    label: "5000 JPY / 380 tokens",
    amountYen: 5000,
    tickets: 380,
    mode: "payment",
    priceId: "price_1TB7nGAgotpEK374zmFlkg89"
  },
  {
    id: "subscription",
    label: "Subscription",
    amountYen: null,
    tickets: 0,
    mode: "subscription",
    priceId: "price_1TB7qtAgotpEK374tZxIcjxm"
  }
]);

export const onRequestOptions = () => onOptions();

function requireEnv(env, name) {
  const value = env[name];
  if (!value) {
    throw new ApiError(500, `${name} is not set`);
  }
  return value;
}

function getOrigin(request) {
  return new URL(request.url).origin;
}

function getSuccessUrl(env, request) {
  return (
    env.STRIPE_SUCCESS_URL ||
    `${getOrigin(request)}/purchage/?checkout=success&session_id={CHECKOUT_SESSION_ID}`
  );
}

function getCancelUrl(env, request) {
  return env.STRIPE_CANCEL_URL || `${getOrigin(request)}/purchage/?checkout=cancel`;
}

function resolvePlan(planId) {
  const id = String(planId || "").trim();
  const plan = PLAN_CONFIG.find((item) => item.id === id);
  if (!plan) {
    throw new ApiError(400, "Unknown plan");
  }
  if (!plan.priceId) {
    throw new ApiError(400, "This plan is not available");
  }
  return plan;
}

function listPlans() {
  return PLAN_CONFIG.map((plan) => ({
    id: plan.id,
    label: plan.label,
    amountYen: plan.amountYen,
    tickets: plan.tickets,
    mode: plan.mode,
    enabled: Boolean(plan.priceId)
  }));
}

async function createCheckoutSession(env, user, plan, request) {
  const stripeKey = requireEnv(env, "STRIPE_SECRET_KEY");
  const successUrl = getSuccessUrl(env, request);
  const cancelUrl = getCancelUrl(env, request);

  const params = new URLSearchParams();
  params.set("mode", plan.mode);
  params.set("success_url", successUrl);
  params.set("cancel_url", cancelUrl);
  params.set("line_items[0][price]", plan.priceId);
  params.set("line_items[0][quantity]", "1");
  params.set("client_reference_id", user.id);
  params.set("customer_email", user.email);
  params.set("metadata[user_id]", user.id);
  params.set("metadata[email]", user.email);
  params.set("metadata[tickets]", String(plan.tickets));
  params.set("metadata[plan_id]", plan.id);
  params.set("metadata[price_id]", plan.priceId);
  params.set("metadata[mode]", plan.mode);
  params.set("metadata[app]", APP_TAG);
  if (plan.mode === "subscription") {
    params.set("subscription_data[metadata][user_id]", user.id);
    params.set("subscription_data[metadata][email]", user.email);
    params.set("subscription_data[metadata][plan_id]", plan.id);
    params.set("subscription_data[metadata][price_id]", plan.priceId);
    params.set("subscription_data[metadata][app]", APP_TAG);
    params.set("subscription_data[metadata][premium]", "true");
  }

  const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: params.toString()
  });

  const bodyText = await stripeResponse.text();
  let body = null;
  try {
    body = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    body = null;
  }

  if (!stripeResponse.ok) {
    const errorMessage = body?.error?.message || "Failed to create Stripe checkout session";
    throw new ApiError(500, errorMessage);
  }

  if (!body?.url) {
    throw new ApiError(500, "Stripe did not return checkout URL");
  }

  return body.url;
}

export async function onRequestGet() {
  try {
    return json({ plans: listPlans() });
  } catch (error) {
    return respondError(error);
  }
}

export async function onRequestPost(context) {
  try {
    const user = await requireAuthedUser(context.request, context.env);
    await getOrCreateTicketRow(context.env, user);
    const payload = await context.request.json().catch(() => ({}));
    const plan = resolvePlan(payload.planId);
    const url = await createCheckoutSession(context.env, user, plan, context.request);
    return json({ url });
  } catch (error) {
    return respondError(error);
  }
}
