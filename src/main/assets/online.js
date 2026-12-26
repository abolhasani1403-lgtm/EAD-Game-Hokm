// EAD Hokm V1.4 — local seats always rotate so that this player is south.
let session = null,
  snapshot = null,
  socket = null,
  hostInfo = null,
  retry,
  toastTimer,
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
    toastTimer = setTimeout(() => ($("notice").textContent = ""), 2400);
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
      `<div class="ver-pill" dir="ltr">EAD · Hokm V1.4</div>` +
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
        `<div style="margin:6px 0">${btn(
          `اتاق ${n(r.code)} · ${escapeText(r.name)} (پیوستن)`,
          `joinDiscovered('${escapeText(r.url)}','${escapeText(r.code)}')`,
          true,
        )}</div>`,
    )
    .join("");
};
function joinDiscovered(url, code) {
  saveNick();
  const nick = saved("hokm_nick") || saved("nick");
  if (!nick) return;
  save("hokm_lan", url);
  session = {
    name: nick,
    code,
    url: url.replace(/^http/, "ws") + "/room",
  };
  connect();
}
function copyHostUrl() {
  const u = hostInfo?.url || saved("hokm_lan");
  if (!u) return;
  if (window.EADAndroid?.copyText) EADAndroid.copyText(u);
  else navigator.clipboard?.writeText(u).catch(() => {});
  toast("آدرس کپی شد: " + u);
}
function setupRoom(lan) {
  saveNick();
  const nick = saved("hokm_nick") || saved("nick");
  if (!nick) return $("nick")?.focus();
  let url =
    location.protocol === (lan ? "http:" : "https:")
      ? location.origin
      : saved(lan ? "hokm_lan" : "hokm_web") || (lan ? "" : "https://ead-hokm.onrender.com");
  if (lan && hasNativeHost()) {
    const ipHint = (() => {
      try {
        return EADAndroid.getLocalIp() + ":8080";
      } catch {
        return "192.168.43.1:8080";
      }
    })();
    popup(
      `<h2>هات‌اسپات · حکم V1.4</h2>` +
        `<p>بدون نیاز به ترماکس! هات‌اسپات یا وای‌فای مشترک را روشن کنید:</p>` +
        btn("ساخت اتاق روی این گوشی", "startLocalHost()", true) +
        `<hr><b>اتاق‌های اطراف</b><div id=rooms></div>` +
        btn("جستجوی دوباره", "scanRooms()") +
        `<details style="margin-top:8px"><summary>ورود دستی با آدرس و کد</summary>` +
        `<input dir=ltr id=host placeholder="${escapeText(ipHint)}" value="${escapeText(url || ipHint)}">` +
        `<input id=code placeholder="کد شش‌رقمی اتاق" inputmode=numeric maxlength=6>` +
        btn("پیوستن دستی", "joinRoom(true,false)", true) +
        `</details>` +
        `<br>${btn("بازگشت", "home()")}<p id=err></p>`,
      "setup",
    );
    scanRooms();
    return;
  }
  popup(
    `<h2>${lan ? "هات‌اسپات" : "آنلاین"} · حکم V1.4</h2>` +
      `<p>${lan ? "میزبان سرور را اجرا کند. بقیه به وای‌فای او وصل شوند و آدرس را وارد کنند." : "آدرس HTTPS سرور مشترک حکم را وارد کنید."}</p>` +
      `<input dir=ltr id=host placeholder="${lan ? "192.168.43.1:8080" : "https://…"}" value="${escapeText(url)}">` +
      `${lan ? btn("این گوشی میزبان است", "$('host').value='127.0.0.1:8080'") : ""}` +
      `${btn("ساخت اتاق", `joinRoom(${lan},true)`, true)}` +
      `<hr><input id=code placeholder="کد شش‌رقمی اتاق" inputmode=numeric maxlength=6>` +
      `${btn("پیوستن", `joinRoom(${lan},false)`, true) + btn("بازگشت", "home()")}<p id=err></p>`,
    "setup",
  );
}
function joinRoom(lan, create) {
  let code = create
    ? ""
    : $("code")
        .value.trim()
        .replace(/[۰-۹]/g, (c) => "۰۱۲۳۴۵۶۷۸۹".indexOf(c));
  if (!create && !/^\d{6}$/.test(code))
    return ($("err").textContent = "کد شش‌رقمی را وارد کنید");
  let url;
  try {
    let raw = $("host").value.trim();
    url = new URL(
      (raw.includes("://") ? "" : lan ? "http://" : "https://") + raw,
    );
    if (
      url.username ||
      url.password ||
      url.protocol !== (lan ? "http:" : "https:")
    )
      throw Error();
    if (lan) {
      if (
        !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)\d+/.test(
          url.hostname,
        ) ||
        !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
      )
        throw Error();
      if (!url.port) url.port = "8080";
    }
  } catch {
    return ($("err").textContent = "آدرس معتبر وارد کنید");
  }
  save(lan ? "hokm_lan" : "hokm_web", url.origin);
  session = {
    name: saved("hokm_nick") || saved("nick"),
    code,
    url: url.origin.replace(/^http/, "ws") + "/room",
  };
  connect();
}
function connect() {
  if (!session) return;
  clearTimeout(retry);
  if (!snapshot) popup("اتصال به میز…<br>" + btn("لغو", "leave()"), "room");
  let ws;
  try {
    ws = socket = new WebSocket(session.url);
  } catch {
    return failed(
      "اتصال مجاز نیست. برای هات‌اسپات از برنامه یا آدرس محلی مرورگر استفاده کنید.",
    );
  }
  const timeout = setTimeout(() => {
    if (ws === socket && ws.readyState !== 1) ws.close();
  }, 14000);
  ws.onopen = () => {
    clearTimeout(timeout);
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
    let data = JSON.parse(e.data);
    if (data.type === "joined") {
      session.token = data.token;
      session.code = data.code;
      toast("");
      return;
    }
    if (data.type === "error") return failed(data.text);
    if (data.type === "chat") return receive(data);
    if (data.type === "state") sync(data);
  };
  ws.onclose = () => {
    clearTimeout(timeout);
    if (ws !== socket || !session) return;
    if (!session.token)
      return failed("اتصال برقرار نشد. آدرس و وضعیت سرور را بررسی کنید.");
    toast("اتصال قطع شد؛ تلاش دوباره…", true);
    retry = setTimeout(connect, 1800);
  };
}
function failed(text) {
  socket?.close();
  socket = null;
  session = null;
  clearTimeout(timer);
  popup(`<p>${escapeText(text)}</p>` + btn("بازگشت", "forceLeave()", true), "failed");
}
function sendMove(kind, more = {}) {
  if (socket?.readyState === 1)
    socket.send(JSON.stringify({ kind, rev: snapshot?.rev, ...more }));
  else toast("در حال اتصال…");
}
function forceLeave() {
  clearTimeout(retry);
  clearTimeout(timer);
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
  ask("خروج شما میز را برای همه می‌بندد. خارج می‌شوید؟", "forceLeave()", "resume()");
}
function confirmLobby() {
  if (!snapshot) return;
  if (snapshot.present.every(Boolean)) {
    if (snapshot.me === 0) sendMove("begin");
    else toast("منتظر شروع بازی توسط میزبان…");
    return;
  }
  toast("اتاق تأیید شد؛ منتظر پیوستن بقیه بازیکنان…");
}
function roomMenu() {
  if (!snapshot) return popup("اتصال…" + btn("لغو", "leave()"), "room");
  const d = snapshot;
  let html = `<b>اتاق ${n(d.code)} · حکم تا ${n(d.target || targetRounds())} دست · V1.4</b><br>`;
  const all = d.present.every(Boolean);
  if (d.stage === "lobby") {
    if (hostInfo?.url) {
      html += `<p dir=ltr style="margin:6px 0"><b>${escapeText(hostInfo.url)}</b></p>` + btn("کپی آدرس برای مرورگر مهمان", "copyHostUrl()");
    }
    html +=
      `<p>صندلی‌های روبه‌رو یارند: ۱ و ۳، ۲ و ۴</p>` +
      d.people
        .map(
          (x, i) =>
            `<p>${n(i + 1)} · ${x ? escapeText(x) : "صندلی خالی"} ${i === d.me ? "(شما)" : ""} ${d.present[i] ? "🟢" : "○"}</p>`,
        )
        .join("");
    html += all
      ? d.me === 0
        ? btn("شروع بازی", "sendMove('begin')", true)
        : "منتظر شروع توسط میزبان"
      : "برای شروع هر چهار نفر باید وصل باشند";
  } else if (d.stage === "end") {
    html +=
      `<h2>${d.over ? (rounds[0] > rounds[1] ? "پیروز مسابقه شدید!" : "حریف برنده شد") : "پایان دست " + n(round)}</h2>` +
      ledger() +
      `<p>آماده: ${n(d.ready.length)} از ۴</p>` +
      (d.ready.includes(d.me)
        ? "در انتظار بقیه"
        : btn(d.over ? "بازی مجدد" : "دست بعدی", "sendMove('next')", true));
  } else {
    html += btn("ادامه", "resume()", true);
  }
  const secondBtn =
    d.stage === "lobby"
      ? all && d.me === 0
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
  snapshot = d;
  if (typeof d.target === "number" && d.target >= 1 && d.target <= 21)
    customTarget = d.target;
  updateChatBtn();
  const rot = (i) => (i < 0 ? -1 : (i + 4 - d.me) % 4),
    teams = (a) => (d.me % 2 ? [a[1], a[0]] : a);
  if (cutCount !== null && d.cuts > cutCount) buzz();
  cutCount = d.cuts;
  if (d.stage === "lobby") {
    if (!$("log") || !$("modal").open) roomMenu();
    return;
  }
  d.people.forEach((x, i) => (names[rot(i)] = escapeText(x)));
  if (!d.present.every(Boolean)) toast("توقف تا بازگشت هر چهار نفر", true);
  else if (old?.present.some((x) => !x)) toast("هر چهار نفر متصل‌اند");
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
  if (
    stage === "end" &&
    (old?.stage !== "end" || !$("log") || !$("modal").open)
  )
    roomMenu();
}
home();
