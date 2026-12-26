// EAD Hokm V1.5 — local seats always rotate so that this player is south.
let session = null,
  snapshot = null,
  socket = null,
  hostInfo = null,
  retry,
  toastTimer,
  pingTimer,
  syncWatchTimer,
  lastServerMsg = 0,
  reconnectDelay = 1200,
  waitingDisconnected = new Set(),
  chatLines = [],
  cutCount = null;
const quick = [
  "👏 آفرین یار!",
  "😂 عجب دستی!",
  "😎 کُت می‌کنیم!",
  "🤦‍♂️ اشتباه کردم!",
  "🔥 چه بازی‌ای!",
  "☕ یه لحظه صبر کن",
  "عجله کن!",
  "زود باش پسر!",
];
const escapeText = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
function saved(k) {
  try {
    return localStorage.getItem(k) || "";
  } catch {
    return "";
  }
}
function save(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
function buzz() {
  try {
    if (window.EADAndroid) EADAndroid.cut();
    else navigator.vibrate?.([100, 55, 125]);
  } catch {}
}
function toast(text, stay = false) {
  clearTimeout(toastTimer);
  $("notice").textContent = text;
  if (!stay)
    toastTimer = setTimeout(() => ($("notice").textContent = ""), 2600);
}
function exitApp() {
  if (hostInfo && window.EADAndroid?.stopHost) {
    try { EADAndroid.stopHost(); } catch {}
  }
  if (window.EADAndroid?.exitApp) {
    EADAndroid.exitApp();
  } else {
    toast("برای خروج از برنامه پنجره را ببندید");
  }
}
function canChatNow() {
  if (!snapshot) return false;
  return (
    snapshot.stage === "end" ||
    snapshot.stage === "collect" ||
    (snapshot.stage === "play" && (!snapshot.trick || snapshot.trick.length === 0))
  );
}
function updateChatBtn() {
  const el = $("chatBtn");
  if (!el) return;
  if (!session || !snapshot || snapshot.stage === "lobby") {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.disabled = !canChatNow();
  el.title = canChatNow()
    ? "ارسال پیام"
    : "پیام فقط بین دست‌ها یا بعد از مشخص شدن برنده مجاز است";
}
function home() {
  popup(
    `<div class="logo">♛</div>` +
      `<h1>میز زمرد • حکم</h1>` +
      `<div class="ver-pill" dir="ltr">EAD · Hokm V1.5</div>` +
      `<input id="nick" placeholder="نام شما" maxlength="16" value="${escapeText(saved("hokm_nick") || saved("nick"))}">` +
      `<button class="gold btn-full" onclick="saveNick();start()">شروع بازی آفلاین</button>` +
      `<div class="menu-grid">` +
      `<button class="gold" onclick="setupRoom(false)">آنلاین</button>` +
      `<button class="gold" onclick="setupRoom(true)">هات‌اسپات</button>` +
      `</div>` +
      `<button class="gold-muted btn-full" style="margin-top:0 !important" onclick="ask('آیا می‌خواهید از برنامه خارج شوید؟','exitApp()','home()')">خروج از برنامه</button>`,
    "home",
  );
}
function saveNick() {
  const el = $("nick");
  if (el) {
    const v = el.value.trim();
    save("hokm_nick", v);
    save("nick", v);
  }
}
function hasNativeHost() {
  return !!(window.EADAndroid && typeof EADAndroid.startHost === "function");
}
function startLocalHost() {
  saveNick();
  const nick = saved("hokm_nick") || saved("nick") || "میزبان";
  save("hokm_nick", nick);
  save("nick", nick);
  let res;
  try {
    res = JSON.parse(EADAndroid.startHost(nick));
  } catch {
    res = { ok: false, error: "امکان راه‌اندازی سرور داخلی نیست" };
  }
  if (!res.ok) {
    if ($("err")) $("err").textContent = res.error || "خطا در شروع سرور";
    return;
  }
  hostInfo = res;
  save("hokm_lan", res.url);
  session = {
    name: nick,
    code: "",
    url: "ws://127.0.0.1:" + (res.port || 8080) + "/room",
  };
  connect();
}
function scanRooms() {
  if (!hasNativeHost()) return;
  const el = $("rooms");
  if (el) el.innerHTML = "<p>در حال جستجوی اتاق در هات‌اسپات…</p>";
  try {
    EADAndroid.discoverRooms();
  } catch {
    if (el) el.innerHTML = "<p>جستجوی خودکار در دسترس نیست.</p>";
  }
}
window.onRoomsFound = function (list) {
  const el = $("rooms");
  if (!el) return;
  if (!list || !list.length) {
    el.innerHTML = "<p>اتاقی پیدا نشد. مطمئن شوید میزبان اتاق ساخته و به یک هات‌اسپات وصلید.</p>";
    return;
  }
  el.innerHTML = list
    .map(
      (r) =>
        `<div style="margin:6px 0">` +
        btn(
          `اتصال به میز ${escapeText(r.host)} (${escapeText(r.ip)})`,
          `joinDiscovered('${escapeText(r.ip)}',${Number(r.port) || 8080})`,
          true,
        ) +
        `</div>`,
    )
    .join("");
};
function joinDiscovered(ip, port) {
  saveNick();
  const nick = saved("hokm_nick") || saved("nick");
  if (!nick) {
    if ($("err")) $("err").textContent = "ابتدا نام خود را وارد کنید";
    return;
  }
  const code = ($("code")?.value || "").replace(/\D/g, "");
  if (code.length !== 6) {
    if ($("err")) $("err").textContent = "کد ۶ رقمی اتاق را از میزبان بگیرید و وارد کنید";
    return;
  }
  save("hokm_lan", `http://${ip}:${port}`);
  session = {
    name: nick,
    code,
    url: `ws://${ip}:${port}/room`,
  };
  connect();
}
function copyHostUrl() {
  if (!hostInfo?.url) return;
  try {
    navigator.clipboard?.writeText(hostInfo.url);
    toast("آدرس کپی شد");
  } catch {
    toast(hostInfo.url);
  }
}
function setupRoom(lan = false) {
  saveNick();
  let defaultUrl = saved("hokm_server");
  if (lan) defaultUrl = saved("hokm_lan") || "http://192.168.43.1:8080";
  else if (!defaultUrl)
    defaultUrl =
      location.protocol.startsWith("http") && location.host
        ? location.origin
        : "https://ead-game-hokm.onrender.com";
  const nativeLan = lan && hasNativeHost();
  popup(
    `<b>${lan ? "بازی هات‌اسپات (شبکه محلی)" : "بازی آنلاین"}</b>` +
      `<input id="nick" placeholder="نام شما" maxlength="16" value="${escapeText(saved("hokm_nick") || saved("nick"))}">` +
      (nativeLan
        ? `<div class="target-row"><span>تعداد دست مسابقه:</span><input id="targetIn" type="number" min="1" max="21" value="${targetRounds()}"></div>` +
          btn("ساخت اتاق (میزبان همین گوشی)", "startLocalHost()", true) +
          `<hr style="opacity:.2;margin:10px 0">` +
          `<input id="code" dir="ltr" placeholder="کد ۶ رقمی اتاق میزبان" maxlength="6">` +
          `<div id="rooms"><p>برای پیوستن به میزبان، جستجو را بزنید:</p></div>` +
          btn("جستجوی اتاق در هات‌اسپات", "scanRooms()") +
          `<details style="margin-top:8px"><summary style="cursor:pointer;opacity:.8">اتصال دستی با IP</summary><input id="url" dir="ltr" placeholder="http://192.168.43.1:8080" value="${escapeText(defaultUrl)}">${btn("ورود دستی", "enter(false,true)")}</details>`
        : `<input id="url" dir="ltr" placeholder="${lan ? "آدرس میزبان، مثل http://192.168.43.1:8080" : "آدرس سرور آنلاین"}" value="${escapeText(defaultUrl)}">` +
          `<div class="target-row"><span>تعداد دست مسابقه:</span><input id="targetIn" type="number" min="1" max="21" value="${targetRounds()}"></div>` +
          `<input id="code" dir="ltr" placeholder="کد ۶ رقمی اتاق (برای پیوستن)" maxlength="6">` +
          btn("ساخت اتاق جدید", `enter(true,${lan})`, true) +
          btn("ورود به اتاق", `enter(false,${lan})`)) +
      `<p id="err"></p>` +
      btn("بازگشت", "home()"),
    "setup",
  );
  if (nativeLan) setTimeout(scanRooms, 200);
}
function socketUrl(raw) {
  let u = raw.trim();
  if (!/^https?:|^wss?:/i.test(u))
    u = (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u)
      ? "http://"
      : "https://") + u;
  u = u.replace(/^http/i, "ws").replace(/\/+$/, "");
  return u.endsWith("/room") ? u : u + "/room";
}
function enter(create, lan) {
  let name = $("nick").value.trim(),
    code = ($("code")?.value || "").replace(/\D/g, ""),
    raw = $("url").value.trim();
  const tEl = $("targetIn");
  if (tEl) {
    const tv = Math.max(1, Math.min(21, parseInt(tEl.value, 10) || 7));
    customTarget = tv;
    save("hokm_target", String(tv));
  }
  if (!name || !raw) return ($("err").textContent = "نام و آدرس سرور لازم است");
  if (!create && code.length !== 6)
    return ($("err").textContent = "کد اتاق ۶ رقمی است");
  save("hokm_nick", name);
  save("nick", name);
  save(lan ? "hokm_lan" : "hokm_server", raw);
  session = { name, code: create ? "" : code, url: socketUrl(raw) };
  connect();
}
function stopHeartbeat() {
  clearInterval(pingTimer);
  pingTimer = null;
  clearTimeout(syncWatchTimer);
  syncWatchTimer = null;
}
function startHeartbeat(ws) {
  stopHeartbeat();
  lastServerMsg = Date.now();
  pingTimer = setInterval(() => {
    if (ws !== socket || !session) return stopHeartbeat();
    if (ws.readyState !== 1) return;
    if (Date.now() - lastServerMsg > 12000) {
      toast("اتصال ضعیف شد؛ بازیابی خودکار…", true);
      try { ws.close(); } catch {}
      return;
    }
    try {
      ws.send(JSON.stringify({ kind: "ping" }));
    } catch {
      try { ws.close(); } catch {}
    }
  }, 5000);
}
function connect() {
  clearTimeout(retry);
  stopHeartbeat();
  if (!session) return;
  if (!snapshot) popup("در حال اتصال به سرور…" + btn("لغو", "leave()"), "connecting");
  let ws;
  try {
    ws = socket = new WebSocket(session.url);
  } catch {
    return failed(
      "اتصال مجاز نیست. برای هات‌اسپات از برنامه یا آدرس محلی مرورگر استفاده کنید.",
    );
  }
  const timeout = setTimeout(() => {
    if (ws === socket && ws.readyState !== 1) {
      try { ws.close(); } catch {}
    }
  }, 12000);
  ws.onopen = () => {
    clearTimeout(timeout);
    reconnectDelay = 1200;
    startHeartbeat(ws);
    if (ws === socket)
      ws.send(
        JSON.stringify({
          kind: "join",
          name: session.name,
          code: session.code,
          token: session.token,
          target: targetRounds(),
        }),
      );
  };
  ws.onmessage = (e) => {
    if (ws !== socket) return;
    lastServerMsg = Date.now();
    let data;
    try {
      data = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;
    if (data.type === "pong") return;
    if (data.type === "joined") {
      session.token = data.token;
      session.code = data.code;
      toast("");
      return;
    }
    if (data.type === "notice") {
      if (data.text) toast(data.text);
      return;
    }
    if (data.type === "error") return failed(data.text);
    if (data.type === "chat") return receive(data);
    if (data.type === "state") sync(data);
  };
  ws.onclose = () => {
    clearTimeout(timeout);
    stopHeartbeat();
    if (ws !== socket || !session) return;
    if (!session.token)
      return failed("اتصال برقرار نشد. آدرس و وضعیت سرور را بررسی کنید.");
    toast("اتصال قطع شد؛ تلاش خودکار برای اتصال مجدد…", true);
    const delay = reconnectDelay;
    reconnectDelay = Math.min(5000, Math.round(reconnectDelay * 1.4));
    retry = setTimeout(connect, delay);
  };
}
window.addEventListener("online", () => {
  if (!session) return;
  if (!socket || socket.readyState !== 1) {
    reconnectDelay = 1000;
    connect();
  } else {
    sendMove("sync");
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !session) return;
  if (!socket || socket.readyState !== 1) {
    reconnectDelay = 1000;
    connect();
  } else {
    sendMove("sync");
  }
});
function failed(text) {
  stopHeartbeat();
  socket?.close();
  socket = null;
  session = null;
  clearTimeout(timer);
  popup(`<p>${escapeText(text)}</p>` + btn("بازگشت", "forceLeave()", true), "failed");
}
function sendMove(kind, more = {}) {
  if (socket?.readyState === 1) {
    const prevRev = snapshot?.rev;
    try {
      socket.send(JSON.stringify({ kind, rev: prevRev, ...more }));
    } catch {
      toast("خطا در ارسال؛ تلاش مجدد…");
      try { socket.close(); } catch {}
      return;
    }
    if (kind === "play" || kind === "trump") {
      clearTimeout(syncWatchTimer);
      syncWatchTimer = setTimeout(() => {
        if (session && socket?.readyState === 1 && snapshot?.rev === prevRev) {
          try {
            socket.send(JSON.stringify({ kind: "sync" }));
          } catch {}
        }
      }, 2500);
    }
  } else {
    toast("در حال اتصال مجدد…");
    if (session && (!socket || socket.readyState > 1)) connect();
  }
}
function forceLeave() {
  clearTimeout(retry);
  clearTimeout(timer);
  stopHeartbeat();
  waitingDisconnected.clear();
  const ws = socket;
  socket = null;
  session = null;
  snapshot = null;
  try {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ kind: "quit" }));
  } catch {}
  try { ws?.close(); } catch {}
  if (hostInfo && window.EADAndroid?.stopHost) {
    try { EADAndroid.stopHost(); } catch {}
  }
  hostInfo = null;
  stage = "home";
  $("modal").oncancel = (e) => {
    e.preventDefault();
    handleBack();
  };
  updateChatBtn();
  home();
}
function leave() {
  if (!snapshot || snapshot.stage === "lobby" || snapshot.stage === "end") {
    return forceLeave();
  }
  ask("در صورت خروج، ربات جای شما را در میز می‌گیرد. خارج می‌شوید؟", "forceLeave()", "resume()");
}
function swapSeat(a, b) {
  if (!snapshot || snapshot.stage !== "lobby") return;
  if (snapshot.me !== (snapshot.hostSeat ?? 0)) return;
  sendMove("swap", { a, b });
}
function confirmLobby() {
  if (!snapshot) return;
  const isHost = snapshot.me === (snapshot.hostSeat ?? 0);
  if (snapshot.present.every(Boolean)) {
    if (isHost) sendMove("begin", { fillBots: false });
    else toast("منتظر شروع بازی توسط میزبان…");
    return;
  }
  if (!isHost) {
    toast("منتظر تأیید و شروع بازی توسط میزبان…");
    return;
  }
  lobbyBotConfirm();
}
function lobbyBotConfirm() {
  if (!snapshot || snapshot.stage !== "lobby") return;
  const d = snapshot;
  const emptyCount = d.people.filter((x) => !x).length;
  const rows = d.people
    .map((x, i) => {
      const team = i % 2 === 0 ? "تیم الف" : "تیم ب";
      const label = x ? `${escapeText(x)}${i === d.me ? " (شما)" : ""}` : "🤖 ربات (جایگزین صندلی خالی)";
      return `<p style="margin:4px 0">${n(i + 1)} · ${label} <small style="opacity:.75">(${team})</small></p>`;
    })
    .join("");
  popup(
    `<b>شروع بازی با ربات</b>` +
      `<p>تعداد ${n(emptyCount)} صندلی خالی است. در صورت تأیید، صندلی‌های خالی با ربات تکمیل شده و بازی بلافاصله شروع می‌شود.</p>` +
      `<div style="margin:8px 0">${rows}</div>` +
      `<p style="font-size:12px;opacity:.8">صندلی‌های ۱ و ۳ هم‌تیمی و صندلی‌های ۲ و ۴ هم‌تیمی هستند.</p>` +
      btn("تأیید و شروع با ربات", "sendMove('begin',{fillBots:true})", true) +
      btn("بازگشت به اتاق (تغییر چیدمان / انتظار)", "roomMenu()"),
    "room",
  );
}
function openDisconnectPrompt(seatIdx) {
  if (!snapshot || snapshot.stage === "lobby") return;
  const name = snapshot.people?.[seatIdx] || `بازیکن ${n(seatIdx + 1)}`;
  popup(
    `<b>قطع اتصال بازیکن</b>` +
      `<p>اتصال <b>${escapeText(name)}</b> قطع شده است.</p>` +
      `<p>می‌خواهید تا زمان اتصال مجدد، ربات به جای او بازی کند یا منتظر اتصال بمانید؟</p>` +
      btn("ادامه با ربات تا اتصال مجدد", `chooseBotTakeover(${seatIdx})`, true) +
      btn("انتظار برای اتصال مجدد", `chooseWaitReconnect(${seatIdx})`),
    "disconnect",
  );
}
function chooseBotTakeover(seatIdx) {
  waitingDisconnected.delete(seatIdx);
  sendMove("setBot", { seat: seatIdx, enable: true });
  resume();
}
function chooseWaitReconnect(seatIdx) {
  waitingDisconnected.add(seatIdx);
  toast("در انتظار اتصال مجدد بازیکن… (از منوی میز می‌توانید ربات را فعال کنید)", true);
  resume();
}
function roomMenu() {
  if (!snapshot) return popup("اتصال…" + btn("لغو", "leave()"), "room");
  const d = snapshot;
  const isHost = d.me === (d.hostSeat ?? 0);
  let html = `<b>اتاق ${n(d.code)} · حکم تا ${n(d.target || targetRounds())} دست · V1.5</b><br>`;
  const all = d.present.every(Boolean);
  if (d.stage === "lobby") {
    if (hostInfo?.url) {
      html += `<p dir=ltr style="margin:6px 0"><b>${escapeText(hostInfo.url)}</b></p>` + btn("کپی آدرس برای مرورگر مهمان", "copyHostUrl()");
    }
    html += `<p>صندلی‌های روبه‌رو یارند: ۱ و ۳ (تیم الف) · ۲ و ۴ (تیم ب)</p>`;
    html += d.people
      .map((x, i) => {
        const up = isHost && i > 0 ? `<button class="gold-muted" style="padding:2px 8px;margin:0 2px;font-size:12px" onclick="swapSeat(${i},${i - 1})">↑</button>` : "";
        const dn = isHost && i < 3 ? `<button class="gold-muted" style="padding:2px 8px;margin:0 2px;font-size:12px" onclick="swapSeat(${i},${i + 1})">↓</button>` : "";
        const team = i % 2 === 0 ? "الف" : "ب";
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin:5px 0;padding:4px 8px;border-radius:8px;background:rgba(255,255,255,.06)">` +
          `<span>${n(i + 1)} (${team}) · ${x ? escapeText(x) : "صندلی خالی"} ${i === d.me ? "(شما)" : ""} ${d.present[i] ? "🟢" : "○"}</span>` +
          `<span>${up}${dn}</span></div>`;
      })
      .join("");
    html += all
      ? isHost
        ? btn("شروع بازی", "sendMove('begin',{fillBots:false})", true)
        : "<p>منتظر شروع بازی توسط میزبان…</p>"
      : isHost
        ? "<p>می‌توانید چیدمان صندلی‌ها را تغییر دهید یا با «تأیید و ادامه» بازی را با ربات شروع کنید.</p>"
        : "<p>منتظر پیوستن بقیه یا شروع توسط میزبان…</p>";
  } else if (d.stage === "end") {
    html +=
      `<h2>${d.over ? (rounds[0] > rounds[1] ? "پیروز مسابقه شدید!" : "حریف برنده شد") : "پایان دست " + n(round)}</h2>` +
      ledger() +
      `<p>آماده: ${n(d.ready.length)} از ۴</p>` +
      (d.ready.includes(d.me)
        ? "در انتظار بقیه"
        : btn(d.over ? "بازی مجدد" : "دست بعدی", "sendMove('next')", true));
  } else {
    const discSeats = [];
    for (let k = 0; k < 4; k++) {
      if (!d.present[k] && !(d.isBot?.[k]) && !(d.botControl?.[k])) {
        discSeats.push(k);
      }
    }
    if (discSeats.length) {
      html += discSeats
        .map(
          (k) =>
            `<p>اتصال <b>${escapeText(d.people[k] || "بازیکن")}</b> قطع است:</p>` +
            btn(`ادامه با ربات جای ${escapeText(d.people[k] || "بازیکن")}`, `chooseBotTakeover(${k})`, true),
        )
        .join("");
    }
    html += btn("ادامه", "resume()", true);
  }
  const secondBtn =
    d.stage === "lobby"
      ? all && isHost
        ? ""
        : btn("تأیید و ادامه", "confirmLobby()", true)
      : canChatNow()
        ? btn("💬 پیام‌ها", "chat()")
        : "";
  popup(
    html +
      "<br>" +
      secondBtn +
      btn(d.stage === "end" && d.over ? "بازگشت به منوی اصلی" : "خروج از میز", "leave()"),
    "room",
  );
}
function receive(d) {
  chatLines.push(`<p><b>${escapeText(d.name)}:</b> ${escapeText(d.text)}</p>`);
  if (chatLines.length > 40) chatLines.shift();
  if ($("log")) {
    showLog();
    return;
  }
  $("chatBtn").textContent = "💬 •";
  if (!$("modal").open) toast(d.name + ": " + d.text);
}
function showLog() {
  let el = $("log");
  el.innerHTML = chatLines.join("") || "هنوز پیامی نیست";
  el.scrollTop = el.scrollHeight;
}
function chat() {
  if (!canChatNow()) {
    toast("پیام فقط بین دست‌ها یا بعد از مشخص شدن برنده مجاز است");
    return;
  }
  $("chatBtn").textContent = "💬";
  popup(
    `<b>گفت‌وگوی میز</b><div id=log></div><div class=quick>${quick.map((q, i) => btn(q, `postChat(${i})`)).join("")}</div><input id=message maxlength=160 placeholder="پیام شما…">${btn("ارسال", "postChat()", true) + btn("بازگشت", "closeChat()")}`,
    "chat",
  );
  showLog();
  $("message").onkeydown = (e) => {
    if (e.key === "Enter") postChat();
  };
}
function postChat(i) {
  if (!canChatNow()) {
    toast("پیام فقط بین دست‌ها یا بعد از مشخص شدن برنده مجاز است");
    return;
  }
  const text = i === undefined ? $("message").value.trim() : quick[i];
  if (text) {
    sendMove("chat", { text });
    $("message").value = "";
    if (i !== undefined) closeChat();
  }
}
function closeChat() {
  if (["end", "lobby"].includes(snapshot.stage)) roomMenu();
  else resume();
}
function sync(d) {
  let old = snapshot;
  if (old && old.code === d.code && d.stage !== "lobby" && typeof d.rev === "number" && typeof old.rev === "number" && d.rev < old.rev) {
    return;
  }
  snapshot = d;
  clearTimeout(syncWatchTimer);
  if (typeof d.target === "number" && d.target >= 1 && d.target <= 21)
    customTarget = d.target;
  updateChatBtn();
  const rot = (i) => (i < 0 ? -1 : (i + 4 - d.me) % 4),
    teams = (a) => (d.me % 2 ? [a[1], a[0]] : a);
  if (cutCount !== null && d.cuts > cutCount) buzz();
  cutCount = d.cuts;
  if (d.stage === "lobby") {
    waitingDisconnected.clear();
    if (!$("log") || !$("modal").open) roomMenu();
    return;
  }
  d.people.forEach((x, i) => {
    const botTag = d.botControl?.[i] && !d.isBot?.[i] ? " 🤖" : "";
    names[rot(i)] = escapeText((x || `بازیکن ${i + 1}`) + botTag);
  });
  let pausedSeat = -1;
  for (let k = 0; k < 4; k++) {
    const active = d.present[k] || d.isBot?.[k] || d.botControl?.[k];
    if (active) {
      waitingDisconnected.delete(k);
    } else if (pausedSeat < 0) {
      pausedSeat = k;
    }
  }
  if (pausedSeat >= 0) {
    const pName = d.people[pausedSeat] || `بازیکن ${n(pausedSeat + 1)}`;
    toast(`اتصال ${pName} قطع است`, true);
  } else if (old && old.present.some((x, k) => !x && !(old.isBot?.[k]) && !(old.botControl?.[k]))) {
    toast("بازی ادامه دارد");
  }
  clearTimeout(timer);
  hakem = rot(d.hakem);
  hakemWinner = rot(d.hakemWinner ?? -1);
  rounds = teams(d.rounds || [0, 0]);
  tricks = teams(d.tricks || [0, 0]);
  round = d.round || 0;
  over = !!d.over;
  records.length = 0;
  for (const row of d.history || []) {
    const wt = d.me % 2 ? 1 - row.wt : row.wt;
    records.push(
      `<tr><td><small>دست ${n(row.round)}</small>${names[rot(row.hakem)]}</td><td><b>${escapeText(row.note)}</b></td><td>${wt === 0 ? "+" + n(row.pts) : "۰"}</td><td>${wt === 1 ? "+" + n(row.pts) : "۰"}</td></tr>`,
    );
  }
  if (
    !old ||
    old.stage === "lobby" ||
    d.stage === "hakem" ||
    (old.stage === "end" && d.stage !== "end")
  )
    closePopup();
  stage = d.stage;
  turn = rot(d.turn);
  trump = d.trump;
  trick = (d.trick || []).map((x) => ({ p: rot(x.p), c: x.c }));
  hakemDraw = (d.hakemDraw || []).map((x) => ({ p: rot(x.p), c: x.c }));
  hands = [[], [], [], []];
  (d.counts || [0, 0, 0, 0]).forEach(
    (length, i) => (hands[rot(i)] = Array(length).fill(-1)),
  );
  hands[0] = Array.isArray(d.hand) ? d.hand.slice() : [];
  if (stage === "hakem") {
    if (hakemWinner >= 0 && hakemDraw.length) {
      const ace = hakemDraw[hakemDraw.length - 1].c;
      msg = `♛ حاکم مشخص شد: ${names[hakemWinner]} (آس ${suits[s(ace)]})`;
    } else if (hakemDraw.length) {
      const last = hakemDraw[hakemDraw.length - 1];
      msg = `قرعه حاکم: ${names[last.p]} · ${ranks[r(last.c)]}${suits[s(last.c)]}`;
    } else {
      msg = "انتخاب حاکم • پخش تک‌به‌تک از سمت راست میزبان تا آس…";
    }
  } else if (stage === "deal5") {
    msg = `حاکم: ${names[hakem]} • پخش ۵ کارت اول…`;
  } else if (stage === "trump") {
    msg = turn
      ? `${names[turn]} در حال انتخاب حکم…`
      : "۵ کارت خود را ببینید و حکم را انتخاب کنید";
  } else if (stage === "deal8") {
    msg = `حکم ${suits[trump]} انتخاب شد • پخش بقیه کارت‌ها…`;
  } else if (stage === "collect") {
    msg = names[turn] + " این دور را برد!";
  } else if (stage === "end") {
    msg = over ? "پایان مسابقه" : "پایان دست " + n(round);
  } else {
    msg = turn
      ? "نوبت " + names[turn]
      : "نوبت شما" +
        (trick.length ? " · خال " + suits[s(trick[0].c)] : " · یک کارت بازی کنید");
  }
  draw();
  if (pausedSeat >= 0 && !waitingDisconnected.has(pausedSeat) && !$("log")) {
    openDisconnectPrompt(pausedSeat);
    return;
  }
  if (
    stage === "end" &&
    (old?.stage !== "end" || !$("log") || !$("modal").open)
  )
    roomMenu();
}
home();
