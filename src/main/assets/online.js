// EAD Hokm V1.7 — local seats always rotate so that this player is south.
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
  hotspotStep = 0;
  const p = HokmProfile.load();
  if (!p) return profileScreen();
  popup(
    `<div class="logo">♛</div><h1>میز زمرد • حکم</h1>` +
    `<div class="ver-pill" dir="ltr">EAD · Hokm V1.7</div><p>خوش آمدی، ${escapeText(p.nickname)}</p>` +
    btn("شروع بازی آفلاین", "offlineSetup()", true) +
    `<div class="menu-grid">${btn("آنلاین", "setupRoom()", true)}${btn("هات‌اسپات", "hotspotChoice()", true)}</div>` +
    btn("ویرایش نام و شناسهٔ بازیکن", "profileScreen()") +
    btn("خروج از برنامه", "ask('آیا می‌خواهید از برنامه خارج شوید؟','exitApp()','home()')"), "home");
}
function profileScreen() {
  const p = HokmProfile.load();
  popup(`<div class="logo">♛</div><h2>${p ? 'پروفایل بازیکن' : 'به میز زمرد خوش آمدید'}</h2>` +
    `<p>${p ? 'تغییر نام، شناسه را عوض نمی‌کند.' : 'برای شروع نام بازیکن را ثبت کنید. شناسه روی همین دستگاه ذخیره می‌شود.'}</p>` +
    (p ? `<p class="profile-id" dir="ltr">${escapeText(p.playerId)}</p>` : '') +
    `<form id="profile-form"><label class="net-label" for="profile-nick">نام بازیکن</label>` +
    `<input id="profile-nick" maxlength="16" required value="${escapeText(p?.nickname || saved('hokm_nick') || saved('nick'))}">` +
    `<p id="err" class="net-error" role="alert"></p><button class="gold" type="submit">${p ? 'ذخیرهٔ نام' : 'ثبت و ورود'}</button></form>` +
    (p ? btn('بازگشت', 'home()') : ''), 'profile');
  $('profile-form').onsubmit = e => {
    e.preventDefault();
    const name = $('profile-nick').value.trim();
    if (!name) return $('err').textContent = 'نام بازیکن را وارد کنید.';
    try { HokmProfile.saveName(name); }
    catch { return $('err').textContent = 'ذخیرهٔ پروفایل در این دستگاه ممکن نیست.'; }
    home();
  };
}
function targetPicker() {
  return `<label class="net-label" for="targetIn">تعداد دست برای برد</label><select id="targetIn">${Hokm.targets.map(v => `<option value="${v}" ${v === targetRounds() ? 'selected' : ''}>${n(v)}</option>`).join('')}</select>`;
}
function takeTarget() {
  const t = Number($('targetIn')?.value);
  if (!Hokm.validTarget(t)) { $('err').textContent = 'تعداد دست باید بین ۱ و ۷ باشد.'; return false; }
  customTarget = t;
  save('hokm_target', String(t));
  return true;
}
function offlineSetup() {
  popup(`<h2>بازی آفلاین</h2>${targetPicker()}<label class="net-label" for="levelIn">سطح ربات‌ها</label>` +
    `<select id="levelIn">${Object.entries({normal:'معمولی',pro:'حرفه‌ای',master:'استاد'}).map(([v,label]) => `<option value="${v}" ${botLevel===v?'selected':''}>${label}</option>`).join('')}</select>` +
    `<p id="err" class="net-error" role="alert"></p>` + btn('شروع بازی','startOffline()',true) + btn('بازگشت','home()'), 'setup');
}
function startOffline() {
  if (!takeTarget()) return;
  const level = $('levelIn').value;
  if (Hokm.validLevel(level)) { botLevel = level; save('hokm_level', level); }
  start();
}
function hasNativeHost() {
  return !!(window.EADAndroid && typeof EADAndroid.startHost === "function");
}
function startLocalHost() {
  const p = HokmProfile.load();
  if (!p) return home();
  const nick = p.nickname;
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
  hotspotStep = 0;
  session = {
    name: nick,
    playerId: p.playerId,
    code: "",
    create: true,
    url: "ws://127.0.0.1:" + (res.port || 8080) + "/room",
  };
  connect();
}
let hotspotStep = 0;
function hotspotChoice() {
  hotspotStep = 1;
  popup(`<h2 class="net-head">بازی شبکهٔ محلی</h2><p>با دوستان روی یک شبکه بازی کنید؛ اینترنت لازم نیست.</p>` +
    `<div class="net-grid"><section class="net-card"><strong>میزبان</strong><p>اتاق بسازید و کد یا آدرس را به اشتراک بگذارید.</p>${btn('ساخت اتاق','hostScreen()',true)}</section>` +
    `<section class="net-card"><strong>مهمان</strong><p>اتاق‌های شبکه را پیدا کنید و به بازی بپیوندید.</p>${btn('پیوستن','guestScreen()',true)}</section></div>` + btn('بازگشت','home()'), 'hotspot-choice');
}
function netStatus(host) {
  if (!hasNativeHost()) return host ? 'میزبانی مستقیم فقط در برنامهٔ اندروید' : 'اتصال از طریق آدرس میزبان';
  try { return EADAndroid.networkStatus(host); } catch { return 'وضعیت شبکه نامشخص است'; }
}
function hostScreen() {
  hotspotStep = 2;
  popup(`<h2 class="net-head">میزبان هات‌اسپات</h2><p>هات‌اسپات گوشی را روشن کنید و از مهمان‌ها بخواهید به آن وصل شوند.</p>` +
    `<section class="net-card"><span id="net-status" class="net-status">${escapeText(netStatus(true))}</span><p>سرور داخلی: متوقف · بازیکنان: ۰ از ۴</p></section>` +
    targetPicker() + `<p id="err" class="net-error" role="alert"></p>` +
    btn('شروع میزبانی','startHotspotHost()',true) + btn('بازگشت','hotspotChoice()'), 'hotspot-host');
}
function startHotspotHost() {
  if (!hasNativeHost()) return $('err').textContent = 'برای میزبانی، برنامهٔ اندروید را باز کنید.';
  if (takeTarget()) startLocalHost();
}
function guestScreen() {
  hotspotStep = 3;
  const local = saved('hokm_lan') || (/^https?:$/.test(location.protocol) ? location.origin : '');
  popup(`<h2 class="net-head">پیوستن به اتاق</h2><p>به شبکهٔ میزبان وصل شوید؛ در صورت نیاز، آدرس و کد اتاق را وارد کنید.</p>` +
    `<p id="net-status" class="net-status">${escapeText(netStatus(false))}</p><div id="rooms" aria-live="polite"></div>` +
    btn('جستجوی مجدد','scanRooms()') +
    `<section class="net-card"><label class="net-label" for="url">آدرس میزبان</label><input id="url" dir="ltr" value="${escapeText(local)}" placeholder="http://192.168.43.1:8080">` +
    `<label class="net-label" for="code">کد اتاق</label><input id="code" inputmode="numeric" maxlength="6" dir="ltr">${btn('اتصال با کد','enter(false,true)',true)}</section>` +
    `<p id="err" class="net-error" role="alert"></p>` + btn('بازگشت','hotspotChoice()'), 'hotspot-guest');
  scanRooms();
}
function scanRooms() {
  const el = $('rooms');
  if (!el) return;
  $('net-status').textContent = netStatus(false);
  if (!hasNativeHost()) { el.textContent = 'برای اتصال از آدرس و کد اتاق استفاده کنید.'; return; }
  el.textContent = 'در حال جستجوی اتاق‌ها…';
  try { EADAndroid.discoverRooms(); } catch { el.textContent = 'جستجو انجام نشد؛ دوباره تلاش کنید.'; }
}
window.onRoomsFound = function (list) {
  const el = $('rooms');
  if (!el) return;
  el.replaceChildren();
  const options = Array.isArray(list) ? list.filter(r => r && /^\d{1,3}(\.\d{1,3}){3}$/.test(r.ip) && /^\d{6}$/.test(r.code)) : [];
  if (!options.length) { el.textContent = 'اتاقی پیدا نشد. اتصال به شبکهٔ میزبان را بررسی کنید یا آدرس را دستی وارد کنید.'; return; }
  $('net-status').textContent = 'اتاق در شبکهٔ محلی پیدا شد';
  for (const room of options) {
    const card = document.createElement('section'); card.className = 'net-card';
    const title = document.createElement('strong'); title.textContent = room.host || 'میزبان';
    const details = document.createElement('p');
    const players = Math.max(0, Math.min(4, Number(room.players) || 0));
    const open = room.stage !== 'in-game' && players < 4;
    details.textContent = `${n(players)} از ۴ بازیکن · ${n(4-players)} صندلی خالی · ${room.stage === 'in-game' ? 'در حال بازی' : open ? 'آمادهٔ پیوستن' : 'تکمیل ظرفیت'} · کد ${n(room.code)}`;
    const join = document.createElement('button'); join.className = 'gold'; join.textContent = 'اتصال'; join.disabled = !open;
    const port = Number(room.port);
    join.onclick = () => { $('url').value = `http://${room.ip}:${Number.isInteger(port) && port>0 && port<=65535 ? port : 8080}`; $('code').value = room.code; enter(false,true); };
    card.append(title, details, join); el.append(card);
  }
};
async function copyHostUrl() {
  if (!hostInfo?.url) return;
  try {
    if (window.EADAndroid?.copyText) EADAndroid.copyText(hostInfo.url);
    else await navigator.clipboard.writeText(hostInfo.url);
    toast('آدرس کپی شد');
  } catch { toast(hostInfo.url); }
}
function setupRoom() {
  const fallback = /^https?:$/.test(location.protocol) ? location.origin : '';
  popup(`<h2 class="net-head">بازی آنلاین</h2><p>آدرس سرور نسخهٔ ۱.۷ را وارد کنید. برای سرور عمومی اتصال امن لازم است.</p>` +
    `<label class="net-label" for="url">آدرس سرور</label><input id="url" dir="ltr" placeholder="https://…" value="${escapeText(saved('hokm_server') || fallback)}">` +
    `<label class="net-label" for="code">کد اتاق مهمان</label><input id="code" dir="ltr" inputmode="numeric" maxlength="6">` +
    targetPicker() + `<p id="err" class="net-error" role="alert"></p>` + btn('ساخت اتاق','enter(true,false)',true) +
    btn('پیوستن به اتاق','enter(false,false)',true) + btn('بازگشت','home()'), 'setup');
}
function socketUrl(raw, lan) {
  const u = new URL(/^(https?|wss?):\/\//i.test(raw) ? raw : (lan ? 'http://' : 'https://') + raw);
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw new Error();
  u.protocol = /^(http:|ws:)$/.test(u.protocol) ? 'ws:' : 'wss:';
  if (!lan && u.protocol !== 'wss:' && !['localhost','127.0.0.1','[::1]'].includes(u.hostname)) throw new Error();
  u.pathname = u.pathname.replace(/\/+$/, '');
  if (!u.pathname.endsWith('/room')) u.pathname = u.pathname.replace(/\/+$/, '') + '/room';
  return u.href;
}
function enter(create, lan) {
  const p = HokmProfile.load();
  if (!p) return home();
  const raw = $('url').value.trim();
  const code = $('code').value.trim().replace(/[۰-۹٠-٩]/g, x => String(x.charCodeAt(0) & 15));
  if (!create && !/^\d{6}$/.test(code)) return $('err').textContent = 'کد اتاق باید ۶ رقمی باشد.';
  if (!raw) return $('err').textContent = 'آدرس سرور را وارد کنید.';
  let url;
  try { url = socketUrl(raw, lan); } catch { return $('err').textContent = 'آدرس نامعتبر است؛ برای سرور عمومی از HTTPS استفاده کنید.'; }
  if (create && !takeTarget()) return;
  save(lan ? 'hokm_lan' : 'hokm_server', raw);
  hotspotStep = 0;
  session = { name: p.nickname, playerId: p.playerId, credential: lan ? undefined : p.credential, create, code: create ? '' : code, url };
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
  if (!session || socket?.readyState === 0 || socket?.readyState === 1) return;
  stopHeartbeat();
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
    if (ws !== socket || !session) return;
    reconnectDelay = 1200;
    startHeartbeat(ws);
    ws.send(
        JSON.stringify({
          kind: "join",
          name: session.name,
          playerId: session.playerId,
          credential: session.credential,
          code: session.code,
          token: session.token,
          create: !!(session.create && !session.token),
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
    if (ws !== socket) return;
    stopHeartbeat();
    socket = null;
    if (!session) return;
    if (!session.token)
      return failed("اتصال برقرار نشد. آدرس و وضعیت سرور را بررسی کنید.");
    toast("اتصال قطع شد؛ تلاش خودکار برای اتصال مجدد…", true);
    const delay = reconnectDelay;
    reconnectDelay = Math.min(5000, Math.round(reconnectDelay * 1.4));
    retry = setTimeout(connect, delay);
  };
}
const _origHandleBack = window.handleBack;
window.handleBack = function () {
  if (modalScreen === 'connecting') return forceLeave();
  if (modalScreen === 'profile' && !HokmProfile.load()) return ask('از برنامه خارج می‌شوید؟','exitApp()','profileScreen()');
  if (hotspotStep === 2 || hotspotStep === 3) {
    hotspotChoice();
    return;
  }
  if (hotspotStep === 1) {
    hotspotStep = 0;
    home();
    return;
  }
  if (typeof _origHandleBack === "function") return _origHandleBack();
  home();
};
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
  clearTimeout(retry);
  stopHeartbeat();
  socket?.close();
  socket = null;
  session = null;
  snapshot = null;
  if (hostInfo && window.EADAndroid?.stopHost) {
    try { EADAndroid.stopHost(); } catch {}
  }
  hostInfo = null;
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
  let html = `<b>اتاق ${n(d.code)} · حکم تا ${n(d.target)} دست · V1.7</b><br>`;
  const all = d.present.every(Boolean);
  if (d.stage === "lobby") {
    if (hostInfo?.url) {
      html += `<section class="net-card"><strong>سرور داخلی فعال</strong><p>${n(d.present.filter(Boolean).length)} از ۴ بازیکن متصل</p><p dir="ltr">${escapeText(hostInfo.url)}</p></section>` + btn("کپی آدرس برای مرورگر مهمان", "copyHostUrl()");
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
  if (!Hokm.validTarget(d.target)) return failed('نسخهٔ سرور یا تعداد دست اتاق سازگار نیست.');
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
