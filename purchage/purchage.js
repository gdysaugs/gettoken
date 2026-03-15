let supabaseClient = null;
let currentSession = null;
let supabaseProjectRef = "";
let currentTickets = null;
let isTicketLoading = false;

const ui = {};
const planMap = new Map();

window.addEventListener("DOMContentLoaded", () => {
  init().catch((error) => {
    showFlash(error?.message || "初期化に失敗しました。", true);
  });
});

async function init() {
  cacheDom();
  bindEvents();

  if (!window.supabase || !window.supabase.createClient) {
    throw new Error("Supabase SDK の読み込みに失敗しました。");
  }

  const config = await fetchPublicConfig();
  supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  supabaseProjectRef = safeProjectRef(config.supabaseUrl);

  await exchangeCodeIfNeeded();
  await loadPlans();

  const { data } = await supabaseClient.auth.getSession();
  currentSession = data.session;
  if (currentSession) {
    await refreshTicketBalance();
  } else {
    applyAuthState();
  }

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    currentSession = session;
    if (!currentSession) {
      currentTickets = null;
      isTicketLoading = false;
      applyAuthState();
      return;
    }
    void refreshTicketBalance();
  });

  showCheckoutResultNotice();
}

function cacheDom() {
  ui.googleLoginBtn = document.getElementById("purchaseGoogleLoginBtn");
  ui.logoutBtn = document.getElementById("purchaseLogoutBtn");
  ui.userState = document.getElementById("purchaseUserState");
  ui.flash = document.getElementById("purchaseFlash");
  ui.planButtons = Array.from(document.querySelectorAll(".plan-buy-btn"));
}

function bindEvents() {
  ui.googleLoginBtn?.addEventListener("click", onGoogleLogin);
  ui.logoutBtn?.addEventListener("click", onLogout);
  ui.planButtons.forEach((button) => {
    button.addEventListener("click", () => onPlanPurchase(button));
  });
}

async function fetchPublicConfig() {
  const response = await fetch("/api/public-config", { method: "GET" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "設定の取得に失敗しました。");
  }
  return payload;
}

async function exchangeCodeIfNeeded() {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("code")) {
    return;
  }

  const { error } = await supabaseClient.auth.exchangeCodeForSession(window.location.href);
  if (error) {
    throw new Error(`ログイン処理に失敗しました: ${error.message}`);
  }

  const cleaned = `${window.location.origin}${window.location.pathname}${window.location.hash}`;
  window.history.replaceState({}, document.title, cleaned);
}

async function loadPlans() {
  const response = await fetch("/api/stripe/checkout", { method: "GET" });
  const payload = await response.json().catch(() => ({}));

  if (!response.ok || !Array.isArray(payload.plans)) {
    throw new Error(payload.error || "購入プランの取得に失敗しました。");
  }

  planMap.clear();
  payload.plans.forEach((plan) => {
    planMap.set(String(plan.id), plan);
  });
}

function showCheckoutResultNotice() {
  const params = new URLSearchParams(window.location.search);
  const status = params.get("checkout");
  if (status === "success") {
    showFlash("決済が完了しました。トークン反映まで数秒かかる場合があります。");
  } else if (status === "cancel") {
    showFlash("決済をキャンセルしました。", true);
  }
}

async function onGoogleLogin() {
  clearFlash();
  ui.googleLoginBtn.disabled = true;

  try {
    const redirectTo = `${window.location.origin}/purchage/`;
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo }
    });

    if (error) {
      throw error;
    }
  } catch (error) {
    showFlash(error?.message || "Google ログインに失敗しました。", true);
    ui.googleLoginBtn.disabled = false;
  }
}

async function onLogout() {
  clearFlash();

  try {
    await supabaseClient.auth.signOut({ scope: "local" });
  } catch (_error) {
    // ignore and clear local cache
  }

  clearSupabaseLocalSession();
  currentSession = null;
  currentTickets = null;
  isTicketLoading = false;
  applyAuthState();
  showFlash("ログアウトしました。");
}

async function refreshTicketBalance() {
  if (!currentSession) {
    currentTickets = null;
    isTicketLoading = false;
    applyAuthState();
    return;
  }

  isTicketLoading = true;
  applyAuthState();

  try {
    const payload = await callAuthedApi("/api/tickets", { method: "GET" });
    const nextTickets = Number(payload?.tickets);
    currentTickets = Number.isFinite(nextTickets) ? nextTickets : 0;
  } catch (error) {
    currentTickets = null;
    showFlash(error?.message || "所持トークン数の取得に失敗しました。", true);
  } finally {
    isTicketLoading = false;
    applyAuthState();
  }
}

async function onPlanPurchase(button) {
  clearFlash();

  const planId = button.dataset.planId || "";
  const plan = planMap.get(planId);

  if (!currentSession) {
    showFlash("購入にはログインが必要です。", true);
    return;
  }

  if (!plan || !plan.enabled) {
    showFlash("このプランは現在利用できません。", true);
    return;
  }

  button.disabled = true;

  try {
    const payload = await callAuthedApi("/api/stripe/checkout", {
      method: "POST",
      body: JSON.stringify({ planId })
    });
    if (!payload?.url) throw new Error("決済ページの作成に失敗しました。");
    window.location.assign(payload.url);
  } catch (error) {
    showFlash(error?.message || "購入開始に失敗しました。", true);
    applyAuthState();
  }
}

function applyAuthState() {
  const email = currentSession?.user?.email || "";
  const isAuthed = Boolean(email);

  if (!isAuthed) {
    ui.userState.textContent = "未ログイン";
    ui.googleLoginBtn.disabled = false;
    ui.googleLoginBtn.textContent = "Googleでログイン/登録";
    ui.logoutBtn.classList.add("hidden");
  } else {
    const ticketText = isTicketLoading
      ? "所持トークン: 取得中..."
      : Number.isFinite(currentTickets)
      ? `所持トークン: ${currentTickets}枚`
      : "所持トークン: -";
    ui.userState.textContent = `ログイン中: ${email} / ${ticketText}`;
    ui.googleLoginBtn.disabled = true;
    ui.googleLoginBtn.textContent = "ログイン済み";
    ui.logoutBtn.classList.remove("hidden");
  }

  updatePlanButtons();
}

function updatePlanButtons() {
  const isAuthed = Boolean(currentSession?.user?.id);

  ui.planButtons.forEach((button) => {
    const planId = button.dataset.planId || "";
    const plan = planMap.get(planId);

    if (!plan || !plan.enabled) {
      button.disabled = true;
      button.textContent = "準備中";
      return;
    }

    if (!isAuthed) {
      button.disabled = true;
      button.textContent = "ログインして購入";
      return;
    }

    button.disabled = false;
    button.textContent = "このプランを購入";
  });
}

async function callAuthedApi(path, init = {}) {
  const session = (await supabaseClient.auth.getSession()).data.session;
  if (!session?.access_token) {
    throw new Error("認証セッションがありません。再ログインしてください。");
  }

  const headers = {
    Authorization: `Bearer ${session.access_token}`
  };
  if (init.body) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(path, {
    ...init,
    headers
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error || payload?.message || `Request failed (${response.status})`);
  }
  return payload;
}

function clearSupabaseLocalSession() {
  const prefixes = [
    supabaseProjectRef ? `sb-${supabaseProjectRef}-` : "",
    "supabase.auth.token"
  ].filter(Boolean);

  const storages = [window.localStorage, window.sessionStorage];
  for (const storage of storages) {
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key) continue;
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      storage.removeItem(key);
    }
  }
}

function safeProjectRef(url) {
  try {
    return new URL(url).hostname.split(".")[0] || "";
  } catch (_error) {
    return "";
  }
}

function clearFlash() {
  ui.flash.textContent = "";
  ui.flash.classList.add("hidden");
  ui.flash.classList.remove("error");
}

function showFlash(message, isError = false) {
  ui.flash.textContent = message;
  ui.flash.classList.remove("hidden");
  ui.flash.classList.toggle("error", Boolean(isError));
}
