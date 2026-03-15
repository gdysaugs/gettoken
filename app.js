let supabaseClient = null;
let currentSession = null;
let currentTickets = 0;
let activeCleanup = null;
let supabaseProjectRef = "";

const ui = {};

window.addEventListener("DOMContentLoaded", () => {
  init().catch((error) => {
    showFlash(error?.message || "初期化に失敗しました。", true);
  });
});

async function init() {
  cacheDom();
  bindEvents();

  if (!window.supabase || !window.supabase.createClient) {
    throw new Error("Supabase SDK の読み込みに失敗しました。再読み込みしてください。");
  }

  const config = await fetchPublicConfig();
  supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  supabaseProjectRef = safeProjectRef(config.supabaseUrl);

  await exchangeCodeIfNeeded();

  const { data } = await supabaseClient.auth.getSession();
  currentSession = data.session;
  applyAuthState();

  supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    currentSession = session;
    applyAuthState();
  });
}

function cacheDom() {
  ui.authSection = document.getElementById("authSection");
  ui.appSection = document.getElementById("appSection");
  ui.googleLoginBtn = document.getElementById("googleLoginBtn");
  ui.userEmail = document.getElementById("userEmail");
  ui.ticketCount = document.getElementById("ticketCount");
  ui.refreshBtn = document.getElementById("refreshBtn");
  ui.logoutBtn = document.getElementById("logoutBtn");
  ui.playBtn = document.getElementById("playBtn");
  ui.flash = document.getElementById("flash");
  ui.gameModal = document.getElementById("gameModal");
  ui.closeModalBtn = document.getElementById("closeModalBtn");
  ui.gameContainer = document.getElementById("gameContainer");
}

function bindEvents() {
  ui.googleLoginBtn?.addEventListener("click", onGoogleLogin);
  ui.refreshBtn?.addEventListener("click", refreshTickets);
  ui.logoutBtn?.addEventListener("click", onLogout);
  ui.playBtn?.addEventListener("click", onPlayInvader);
  ui.closeModalBtn?.addEventListener("click", closeGameModal);
  ui.gameModal?.addEventListener("click", (event) => {
    if (event.target === ui.gameModal) {
      closeGameModal();
    }
  });
}

async function fetchPublicConfig() {
  const response = await fetch("/api/public-config", { method: "GET" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "設定の取得に失敗しました。環境変数を確認してください。");
  }

  return payload;
}

async function exchangeCodeIfNeeded() {
  const params = new URLSearchParams(window.location.search);
  const hasCode = params.has("code");

  if (!hasCode) {
    return;
  }

  const { error } = await supabaseClient.auth.exchangeCodeForSession(window.location.href);
  if (error) {
    throw new Error(`ログイン処理に失敗しました: ${error.message}`);
  }

  const cleaned = `${window.location.origin}${window.location.pathname}${window.location.hash}`;
  window.history.replaceState({}, document.title, cleaned);
}

async function onGoogleLogin() {
  clearFlash();
  ui.googleLoginBtn.disabled = true;

  try {
    const redirectTo = `${window.location.origin}/`;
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
    // fallback to local session clear
  }

  clearSupabaseLocalSession();
  currentSession = null;
  closeGameModal();
  applyAuthState();
  showFlash("ログアウトしました。");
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

function applyAuthState() {
  const isAuthed = Boolean(currentSession);
  ui.authSection.classList.toggle("hidden", isAuthed);
  ui.appSection.classList.toggle("hidden", !isAuthed);

  if (!isAuthed) {
    currentTickets = 0;
    ui.userEmail.textContent = "-";
    ui.ticketCount.textContent = "0";
    ui.playBtn.disabled = true;
    return;
  }

  ui.userEmail.textContent = currentSession.user?.email || "unknown";
  refreshTickets().catch((error) => {
    showFlash(error?.message || "トークン残高の取得に失敗しました。", true);
  });
}

async function refreshTickets() {
  clearFlash();
  const payload = await callApi("/api/tickets", { method: "GET" });
  currentTickets = Number(payload.tickets || 0);
  ui.ticketCount.textContent = String(currentTickets);
  ui.playBtn.disabled = currentTickets < 1;
  if (currentTickets < 1) {
    showFlash("トークン不足です。トークンを追加してからプレイしてください。", true);
  }
}

async function onPlayInvader() {
  clearFlash();

  if (!currentSession) {
    showFlash("ログインが必要です。", true);
    return;
  }

  ui.playBtn.disabled = true;

  try {
    const payload = await callApi("/api/invader-play", {
      method: "POST",
      body: JSON.stringify({ cost: 1 })
    });

    currentTickets = Number(payload.ticketsLeft || 0);
    ui.ticketCount.textContent = String(currentTickets);
    showFlash(`1トークン消費しました。残り ${currentTickets} トークン。`);
    openGameModal();
    startInvader(ui.gameContainer);
  } catch (error) {
    showFlash(error?.message || "プレイ開始に失敗しました。", true);
  } finally {
    ui.playBtn.disabled = currentTickets < 1;
  }
}

async function callApi(path, init = {}) {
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
    const message = payload.error || payload.message || `Request failed (${response.status})`;
    throw new Error(message);
  }

  return payload;
}

function openGameModal() {
  ui.gameModal.classList.remove("hidden");
  ui.gameModal.setAttribute("aria-hidden", "false");
}

function closeGameModal() {
  if (typeof activeCleanup === "function") {
    activeCleanup();
  }
  activeCleanup = null;
  ui.gameContainer.innerHTML = "";
  ui.gameModal.classList.add("hidden");
  ui.gameModal.setAttribute("aria-hidden", "true");
}

function startInvader(container) {
  if (typeof activeCleanup === "function") {
    activeCleanup();
    activeCleanup = null;
  }

  container.innerHTML = "";

  const wrapper = document.createElement("div");
  wrapper.className = "invader-wrap";

  const info = document.createElement("p");
  info.className = "invader-info";
  info.textContent = "操作: ←/→ または A/D、Space でショット";

  const canvas = document.createElement("canvas");
  canvas.id = "invaderCanvas";
  canvas.width = 800;
  canvas.height = 450;

  const mobileControls = document.createElement("div");
  mobileControls.className = "mobile-controls";
  mobileControls.innerHTML = `
    <button type="button" data-action="left">Left</button>
    <button type="button" data-action="shoot">Shoot</button>
    <button type="button" data-action="right">Right</button>
  `;

  wrapper.append(info, canvas, mobileControls);
  container.appendChild(wrapper);

  const ctx = canvas.getContext("2d");
  let frameId = null;
  let gameEnded = false;
  let score = 0;

  const keys = {
    left: false,
    right: false,
    shoot: false
  };

  const player = {
    x: canvas.width / 2 - 22,
    y: canvas.height - 36,
    w: 44,
    h: 16,
    speed: 300
  };

  const bullets = [];
  const enemies = [];

  let enemyDirection = 1;
  let enemySpeed = 46;
  let lastShot = 0;

  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      enemies.push({
        x: 80 + col * 72,
        y: 48 + row * 46,
        w: 34,
        h: 22,
        alive: true
      });
    }
  }

  function finish(message) {
    gameEnded = true;
    info.textContent = `${message} | Score: ${score}`;
  }

  function shoot(now) {
    if (now - lastShot < 180) return;
    bullets.push({ x: player.x + player.w / 2 - 2, y: player.y - 8, w: 4, h: 10, speed: 420 });
    lastShot = now;
  }

  function update(deltaMs, now) {
    const dt = deltaMs / 1000;

    if (keys.left) player.x -= player.speed * dt;
    if (keys.right) player.x += player.speed * dt;

    player.x = Math.max(0, Math.min(canvas.width - player.w, player.x));

    if (keys.shoot) shoot(now);

    bullets.forEach((bullet) => {
      bullet.y -= bullet.speed * dt;
    });

    for (let i = bullets.length - 1; i >= 0; i -= 1) {
      if (bullets[i].y + bullets[i].h < 0 || bullets[i].y < -9000) {
        bullets.splice(i, 1);
      }
    }

    let hitWall = false;
    enemies.forEach((enemy) => {
      if (!enemy.alive) return;
      enemy.x += enemyDirection * enemySpeed * dt;
      if (enemy.x <= 8 || enemy.x + enemy.w >= canvas.width - 8) {
        hitWall = true;
      }
    });

    if (hitWall) {
      enemyDirection *= -1;
      enemies.forEach((enemy) => {
        if (!enemy.alive) return;
        enemy.y += 16;
      });
    }

    enemies.forEach((enemy) => {
      if (!enemy.alive) return;
      if (enemy.y + enemy.h >= player.y) {
        finish("Game over");
      }
    });

    bullets.forEach((bullet) => {
      enemies.forEach((enemy) => {
        if (!enemy.alive) return;
        const overlap =
          bullet.x < enemy.x + enemy.w &&
          bullet.x + bullet.w > enemy.x &&
          bullet.y < enemy.y + enemy.h &&
          bullet.y + bullet.h > enemy.y;

        if (overlap) {
          enemy.alive = false;
          bullet.y = -9999;
          score += 10;
        }
      });
    });

    const aliveCount = enemies.filter((enemy) => enemy.alive).length;
    if (aliveCount === 0) {
      finish("Clear");
    }

    enemySpeed = 46 + (32 - aliveCount) * 2;
    if (!gameEnded) {
      info.textContent = `Score: ${score} | Remaining: ${aliveCount}`;
    }
  }

  function render() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = "#6ee7ff";
    ctx.fillRect(player.x, player.y, player.w, player.h);

    ctx.fillStyle = "#89ff9e";
    bullets.forEach((bullet) => {
      ctx.fillRect(bullet.x, bullet.y, bullet.w, bullet.h);
    });

    enemies.forEach((enemy) => {
      if (!enemy.alive) return;
      ctx.fillStyle = "#ff7ea0";
      ctx.fillRect(enemy.x, enemy.y, enemy.w, enemy.h);
      ctx.fillStyle = "#221229";
      ctx.fillRect(enemy.x + 8, enemy.y + 7, 6, 6);
      ctx.fillRect(enemy.x + 20, enemy.y + 7, 6, 6);
    });

    if (gameEnded) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 34px Segoe UI";
      ctx.fillText("Round End", canvas.width / 2 - 95, canvas.height / 2);
    }
  }

  let lastTime = performance.now();

  function loop(now) {
    const delta = now - lastTime;
    lastTime = now;

    if (!gameEnded) {
      update(delta, now);
    }

    render();
    frameId = requestAnimationFrame(loop);
  }

  function onKeyDown(event) {
    if (event.code === "ArrowLeft" || event.code === "KeyA") keys.left = true;
    if (event.code === "ArrowRight" || event.code === "KeyD") keys.right = true;
    if (event.code === "Space") {
      event.preventDefault();
      keys.shoot = true;
    }
  }

  function onKeyUp(event) {
    if (event.code === "ArrowLeft" || event.code === "KeyA") keys.left = false;
    if (event.code === "ArrowRight" || event.code === "KeyD") keys.right = false;
    if (event.code === "Space") keys.shoot = false;
  }

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  const mobileDown = (action) => {
    if (action === "left") keys.left = true;
    if (action === "right") keys.right = true;
    if (action === "shoot") keys.shoot = true;
  };

  const mobileUp = () => {
    keys.left = false;
    keys.right = false;
    keys.shoot = false;
  };

  mobileControls.querySelectorAll("button").forEach((button) => {
    button.addEventListener("pointerdown", () => mobileDown(button.dataset.action));
    button.addEventListener("pointerup", mobileUp);
    button.addEventListener("pointerleave", mobileUp);
  });

  frameId = requestAnimationFrame(loop);

  activeCleanup = () => {
    if (frameId) cancelAnimationFrame(frameId);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
  };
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
