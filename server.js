// EAD Hokm V1.7 — authoritative online table server
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  { randomInt, randomBytes } = require("node:crypto"),
  { WebSocketServer } = require("ws");

const Hokm = require('./src/main/assets/ai/hokm-engine');
const { createRegistry, validId } = require('./profile-registry');
const profiles = createRegistry();
const assets = path.join(__dirname, "src/main/assets");
const scripts = new Set(['/online.js','/profile.js','/ai/hokm-engine.js','/network.css']);
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const home = url === "/" || url === "/index.html";
  res.setHeader('Cache-Control', 'no-cache');
  if (scripts.has(url)) {
    res.setHeader('Content-Type', url.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
    return fs.createReadStream(path.join(assets, url)).on('error', () => res.end()).pipe(res);
  }
  if (!home && !/^\/court\/[KQJ][SHCD]\.webp$/.test(url)) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader(
    "Content-Type",
    home ? "text/html; charset=utf-8" : "image/webp",
  );
  res.setHeader("X-Frame-Options", "DENY");
  fs.createReadStream(path.join(assets, home ? "index.html" : url))
    .on("error", () => res.end())
    .pipe(res);
});

const hub = new WebSocketServer({ server, path: "/room", maxPayload: 4096 }),
  rooms = new Map();

const suit = (c) => Math.floor(c / 13),
  rank = (c) => c % 13,
  send = (ws, data) => {
    if (ws?.readyState === 1) {
      try {
        ws.send(JSON.stringify(data));
      } catch {}
    }
  };

function score(c, lead, trump) {
  return rank(c) + (suit(c) === trump ? 30 : suit(c) === lead ? 15 : 0);
}
function winner(g) {
  const lead = suit(g.trick[0].c);
  return g.trick.reduce((a, b) =>
    score(a.c, lead, g.trump) > score(b.c, lead, g.trump) ? a : b,
  );
}
const isConnected = (p) => !!(p && p.ws && p.ws.readyState === 1);
const isBotControlled = (p) => !!(p && (p.isBot || p.botControl));
const isSeatActive = (p) => !!(p && (p.isBot || p.botControl || isConnected(p)));
const canProgress = (g) => g.seats.every((p) => isSeatActive(p));
const hasConnectedHuman = (g) => g.seats.some((p) => p && !p.isBot && isConnected(p));
function hostSeat(g) {
  if (g.hostToken) {
    const idx = g.seats.findIndex((p) => p && !p.isBot && p.token === g.hostToken);
    if (idx >= 0) return idx;
  }
  const fallback = g.seats.findIndex((p) => p && !p.isBot && isConnected(p));
  if (fallback >= 0) {
    g.hostToken = g.seats[fallback].token;
    return fallback;
  }
  return g.seats.findIndex((p) => p && !p.isBot);
}
function broadcast(g, event) {
  for (const p of g.seats) send(p?.ws, event);
}
function buildDeck() {
  const d = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  if (new Set(d).size !== 52 || d.length !== 52) {
    throw new Error("Deck integrity check failed");
  }
  return d;
}
function botChooseCard(g, seatIdx) {
  return Hokm.choose({player: seatIdx, hand: g.hands[seatIdx], history: g.publicTricks,
    trick: g.trick, trump: g.trump, tricks: g.tricks, hakem: g.hakem, rounds: g.rounds, target: g.target}, 'pro');
}
function payload(g, i) {
  return {
    type: "state",
    code: g.code,
    target: g.target,
    stage: g.stage,
    turn: g.turn,
    round: g.round,
    rev: g.rev,
    hakem: g.hakem,
    hakemDraw: g.hakemDraw || [],
    hakemWinner: g.hakemWinner ?? -1,
    trump: g.trump,
    trick: g.trick || [],
    tricks: g.tricks || [0, 0],
    rounds: g.rounds || [0, 0],
    history: g.history || [],
    over: !!g.over,
    ready: g.ready || [],
    cuts: g.cuts || 0,
    me: i,
    hostSeat: hostSeat(g),
    people: g.seats.map((x) => x?.name ?? null),
    present: g.seats.map((x) => isConnected(x)),
    isBot: g.seats.map((x) => !!x?.isBot),
    botControl: g.seats.map((x) => isBotControlled(x)),
    hand: g.hands?.[i] || [],
    counts: g.hands ? g.hands.map((h) => h.length) : [0, 0, 0, 0],
  };
}
function update(g) {
  g.rev++;
  g.touch = Date.now();
  g.seats.forEach((p, i) => {
    if (isConnected(p)) send(p.ws, payload(g, i));
  });
  scheduleBotIfNeeded(g);
}
function sendState(g, i) {
  const p = g.seats[i];
  if (isConnected(p)) send(p.ws, payload(g, i));
}
function autoReadyBots(g) {
  if (g.stage !== "end") return false;
  let changed = false;
  for (let k = 0; k < 4; k++) {
    if (isBotControlled(g.seats[k]) && !g.ready.includes(k)) {
      g.ready.push(k);
      changed = true;
    }
  }
  return changed;
}
function scheduleBotIfNeeded(g) {
  if (!rooms.has(g.code)) return;
  if (!canProgress(g)) return;
  if (g.stage === "end") {
    const changed = autoReadyBots(g);
    if (g.ready.length >= 4 && hasConnectedHuman(g)) {
      const expectedRev = g.rev;
      setTimeout(() => {
        if (!rooms.has(g.code) || g.stage !== "end" || g.rev !== expectedRev) return;
        if (g.over) {
          Object.assign(g, { rounds: [0, 0], history: [], round: 0, over: false });
          startHakemDraw(g);
        } else {
          dealRound(g);
        }
      }, 600);
    } else if (changed) {
      g.seats.forEach((p, i) => {
        if (isConnected(p)) send(p.ws, payload(g, i));
      });
    }
    return;
  }
  if (g.stage !== "trump" && g.stage !== "play") return;
  const turnIdx = g.turn;
  if (!isBotControlled(g.seats[turnIdx])) return;
  const expectedRev = g.rev;
  const delay = g.stage === "trump" ? 750 : 620;
  setTimeout(() => {
    if (
      !rooms.has(g.code) ||
      g.rev !== expectedRev ||
      g.turn !== turnIdx ||
      !canProgress(g) ||
      !isBotControlled(g.seats[turnIdx])
    )
      return;
    if (g.stage === "trump") {
      g.trump = Hokm.chooseTrump(g.hands?.[turnIdx] || [], 'pro');
      dealRemaining8(g);
    } else if (g.stage === "play") {
      const c = botChooseCard(g, turnIdx);
      if (c !== undefined) executePlay(g, turnIdx, c);
    }
  }, delay);
}

// Step 1: Deal ONE face-up card at a time starting from seat 1 until an Ace appears.
function startHakemDraw(g) {
  Object.assign(g, {
    stage: "hakem",
    hands: [[], [], [], []],
    trick: [],
    tricks: [0, 0],
    trump: -1,
    hakemDraw: [],
    hakemWinner: -1,
    ready: [],
    deck: buildDeck(),
  });
  let idx = 1;
  update(g);
  function step() {
    if (!rooms.has(g.code) || g.stage !== "hakem") return;
    if (!canProgress(g)) {
      setTimeout(step, 500);
      return;
    }
    const c = g.deck.pop();
    const seat = idx % 4;
    g.hakemDraw.push({ p: seat, c });
    if (g.hakemDraw.length > 4) g.hakemDraw.shift();
    g.turn = seat;
    if (rank(c) === 12) {
      g.hakem = seat;
      g.hakemWinner = seat;
      update(g);
      setTimeout(() => {
        if (!rooms.has(g.code) || g.stage !== "hakem") return;
        g.hakemDraw = [];
        dealRound(g);
      }, 1900);
      return;
    }
    update(g);
    idx++;
    setTimeout(step, 460);
  }
  setTimeout(step, 450);
}

function dealRound(g) {
  Object.assign(g, {
    stage: "deal5",
    publicTricks: [],
    round: g.round + 1,
    hands: [[], [], [], []],
    trick: [],
    tricks: [0, 0],
    trump: -1,
    ready: [],
    deck: buildDeck(),
  });
  for (let i = 0; i < 20; i++) {
    const p = (g.hakem + Math.floor(i / 5)) % 4;
    g.hands[p].push(g.deck.pop());
  }
  const all20 = [...g.hands[0], ...g.hands[1], ...g.hands[2], ...g.hands[3]];
  if (new Set(all20).size !== 20 || all20.length !== 20) {
    throw new Error("Deal5 integrity check failed");
  }
  g.turn = g.hakem;
  const rId = g.round;
  update(g);
  setTimeout(() => {
    if (!rooms.has(g.code) || g.stage !== "deal5" || g.round !== rId) return;
    g.stage = "trump";
    g.turn = g.hakem;
    update(g);
  }, 1500);
}

function dealRemaining8(g) {
  g.stage = "deal8";
  for (let i = 0; i < 32; i++) {
    const p = (g.hakem + Math.floor(i / 4)) % 4;
    g.hands[p].push(g.deck.pop());
  }
  const all52 = [...g.hands[0], ...g.hands[1], ...g.hands[2], ...g.hands[3]];
  if (new Set(all52).size !== 52 || all52.length !== 52) {
    throw new Error("Deal52 integrity check failed");
  }
  const rId = g.round;
  update(g);
  setTimeout(() => {
    if (!rooms.has(g.code) || g.stage !== "deal8" || g.round !== rId) return;
    g.stage = "play";
    g.turn = g.hakem;
    update(g);
  }, 1700);
}

function finish(g) {
  g.stage = "end";
  const wt = g.tricks[0] >= 7 ? 0 : 1;
  const loserTricks = g.tricks[1 - wt];
  const ht = g.hakem % 2;
  let pts = 1,
    note = `${g.tricks[0]}-${g.tricks[1]}`;
  if (loserTricks === 0) {
    if (wt !== ht) {
      pts = 3;
      note = "حاکم‌کت (+۳)";
    } else {
      pts = 2;
      note = "کُت (+۲)";
    }
  }
  g.rounds[wt] += pts;
  g.history.unshift({
    round: g.round,
    hakem: g.hakem,
    wt,
    pts,
    note,
    tricks: g.tricks.slice(),
  });
  if (wt !== ht) g.hakem = (g.hakem + 1) % 4;
  g.over = g.rounds[0] >= g.target || g.rounds[1] >= g.target;
  autoReadyBots(g);
}

function executePlay(g, i, c) {
  const h = g.hands?.[i] || [];
  if (!h.includes(c)) return false;
  if (g.trick.length) {
    const lead = suit(g.trick[0].c);
    if (suit(c) !== lead && h.some((x) => suit(x) === lead)) return false;
    if (
      lead !== g.trump &&
      suit(c) === g.trump &&
      score(c, lead, g.trump) > score(winner(g).c, lead, g.trump)
    ) {
      g.cuts++;
    }
  }
  h.splice(h.indexOf(c), 1);
  g.trick.push({ p: i, c });
  g.turn = (i + 1) % 4;
  if (g.trick.length === 4) {
    g.turn = winner(g).p;
    g.stage = "collect";
    g.tricks[g.turn % 2]++;
    const cRound = g.round;
    setTimeout(() => {
      if (!rooms.has(g.code) || g.stage !== "collect" || g.round !== cRound)
        return;
      if (g.tricks[0] >= 7 || g.tricks[1] >= 7) {
        finish(g);
      } else {
        g.stage = "play";
        g.publicTricks.push(g.trick);
        g.trick = [];
      }
      update(g);
    }, 1050);
  }
  update(g);
  return true;
}

function action(g, i, m) {
  if (m.kind === "ping") {
    send(g.seats[i]?.ws, { type: "pong", t: Date.now() });
    return;
  }
  if (m.kind === "sync") {
    sendState(g, i);
    return;
  }
  if (m.kind === "chat") {
    const canChat =
      g.stage === "end" ||
      g.stage === "collect" ||
      (g.stage === "play" && g.trick.length === 0);
    if (!canChat) return;
    if (typeof m.text !== "string" || !m.text.trim() || m.text.length > 160)
      return;
    const p = g.seats[i];
    if (!p || Date.now() - p.sent < 600) return;
    p.sent = Date.now();
    broadcast(g, { type: "chat", name: p.name, text: m.text.trim() });
    return;
  }
  if (g.stage === "lobby" && m.kind === "swap") {
    if (i !== hostSeat(g)) return sendState(g, i);
    const a = m.a,
      b = m.b;
    if (
      !Number.isInteger(a) ||
      !Number.isInteger(b) ||
      a < 0 ||
      a > 3 ||
      b < 0 ||
      b > 3 ||
      a === b
    )
      return sendState(g, i);
    const tmp = g.seats[a];
    g.seats[a] = g.seats[b];
    g.seats[b] = tmp;
    if (g.seats[a]?.ws) g.seats[a].ws.i = a;
    if (g.seats[b]?.ws) g.seats[b].ws.i = b;
    return update(g);
  }
  if (g.stage === "lobby" && m.kind === "begin") {
    if (i !== hostSeat(g)) return sendState(g, i);
    if (m.fillBots) {
      for (let k = 0; k < 4; k++) {
        if (!g.seats[k]) {
          g.seats[k] = {
            name: `ربات ${k + 1}`,
            isBot: true,
            botControl: true,
            ws: null,
            token: null,
            sent: 0,
          };
        }
      }
    }
    if (!canProgress(g)) return sendState(g, i);
    return startHakemDraw(g);
  }
  if (g.stage !== "lobby" && m.kind === "setBot") {
    const sIdx = m.seat;
    if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx > 3) return sendState(g, i);
    const target = g.seats[sIdx];
    if (!target || target.isBot || isConnected(target)) return sendState(g, i);
    target.botControl = !!m.enable;
    if (target.botControl) {
      broadcast(g, {
        type: "notice",
        text: `ربات تا اتصال مجدد جای «${target.name}» بازی می‌کند`,
      });
    }
    return update(g);
  }
  if (!canProgress(g)) {
    sendState(g, i);
    return;
  }
  if (g.stage === "end" && m.kind === "next" && !g.ready.includes(i)) {
    g.ready.push(i);
    autoReadyBots(g);
    if (g.ready.length < 4) return update(g);
    if (g.over) {
      Object.assign(g, { rounds: [0, 0], history: [], round: 0, over: false });
      return startHakemDraw(g);
    }
    return dealRound(g);
  }
  if (i !== g.turn || m.rev !== g.rev) {
    sendState(g, i);
    return;
  }
  if (g.stage === "trump" && m.kind === "trump") {
    const k = m.k;
    if (!Number.isInteger(k) || k < 0 || k > 3) {
      sendState(g, i);
      return;
    }
    g.trump = k;
    return dealRemaining8(g);
  }
  if (g.stage === "play" && m.kind === "play") {
    if (!executePlay(g, i, m.c)) sendState(g, i);
    return;
  }
  sendState(g, i);
}

function detach(ws, quit = false) {
  const g = ws.room;
  if (!g) return;
  ws.room = null;
  const idx = ws.i;
  const seat = g.seats[idx];
  if (seat?.ws !== ws) return;
  seat.ws = null;
  if (g.stage === "lobby") {
    if (quit) {
      g.seats[idx] = null;
      if (g.hostToken === seat.token) g.hostToken = null;
      update(g);
      return;
    }
    setTimeout(() => {
      if (g.stage === "lobby" && g.seats[idx] === seat && !seat.ws) {
        g.seats[idx] = null;
        if (g.hostToken === seat.token) g.hostToken = null;
        update(g);
      }
    }, 30000);
    update(g);
    return;
  }
  if (quit) {
    if (!hasConnectedHuman(g)) {
      rooms.delete(g.code);
      return;
    }
    const oldName = seat.name;
    seat.isBot = true;
    seat.botControl = true;
    seat.token = null;
    if (!seat.name.includes("ربات")) seat.name = `${seat.name} (ربات)`;
    broadcast(g, {
      type: "notice",
      text: `«${oldName}» از میز خارج شد؛ ربات جایگزین شد`,
    });
    update(g);
    return;
  }
  seat.botControl = false;
  broadcast(g, {
    type: "notice",
    text: `اتصال «${seat.name}» قطع شد`,
  });
  update(g);
}

hub.on("connection", (ws) => {
  ws.alive = true;
  ws.on("pong", () => (ws.alive = true));
  ws.on("error", () => ws.terminate());
  ws.on("close", () => detach(ws));
  let windowStart = 0,
    count = 0;
  ws.on("message", (data) => {
    ws.alive = true;
    if (Date.now() - windowStart > 1000) {
      count = 0;
      windowStart = Date.now();
    }
    if (++count > 24) return ws.close();
    let m;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    if (ws.room) {
      if (m.kind === "quit") {
        detach(ws, true);
        return ws.close();
      }
      return action(ws.room, ws.i, m);
    }
    const reject = (text) => {
      send(ws, { type: "error", text });
      ws.close();
    };
    if (
      m.kind !== "join" ||
      typeof m.name !== "string" ||
      !m.name.trim() ||
      m.name.length > 16
    )
      return reject("نام معتبر وارد کنید");
    if (!validId(m.playerId) || !validId(m.credential)) return reject('پروفایل نسخهٔ ۱.۷ لازم است');
    const creating = m.create === true && !m.code && !m.token;
    if (creating && !Hokm.validTarget(m.target)) return reject('تعداد دست باید عددی صحیح بین ۱ و ۷ باشد');
    if (creating && rooms.size >= 500) return reject('سرور پر است');
    let g = rooms.get(m.code);
    if (!creating && !g) return reject('اتاق پیدا نشد');
    if (!creating && m.token && !g.seats.some(p => p && p.token === m.token && p.playerId === m.playerId))
      return reject('نشست منقضی شده است');
    if (!creating && !m.token && (g.stage !== 'lobby' || !g.seats.includes(null)))
      return reject('اتاق پر است یا بازی شروع شده است');
    if (!creating && !m.token && g.seats.some(p => p?.playerId === m.playerId))
      return reject('این شناسه قبلاً در اتاق نشسته است');
    try {
      if (!profiles.verify(m.playerId, m.credential, m.name.trim())) return reject('شناسه به پروفایل دیگری تعلق دارد');
    } catch (err) {
      console.error('Profile database error:', err.code);
      return reject('ثبت پروفایل فعلاً ممکن نیست');
    }
    if (creating) {
      let code;
      do {
        code = String(randomInt(100000, 1000000));
      } while (rooms.has(code));
      g = {
        code,
        target: m.target,
        stage: "lobby",
        seats: Array(4).fill(null),
        hostToken: null,
        round: 0,
        hakem: 0,
        hakemDraw: [],
        hakemWinner: -1,
        trump: -1,
        turn: 0,
        trick: [],
        tricks: [0, 0],
        rounds: [0, 0],
        history: [],
        rev: 0,
        cuts: 0,
        ready: [],
        over: false,
        touch: Date.now(),
      };
      rooms.set(code, g);
    }
    if (!g) return reject("اتاق پیدا نشد");
    let i;
    let reconnected = false;
    if (m.token) {
      i = g.seats.findIndex((x) => x && x.token === m.token && x.playerId === m.playerId);
      if (i < 0) return reject("نشست منقضی شده است");
      const previous = g.seats[i].ws;
      if (previous) { previous.room = null; previous.close(); }
      g.seats[i].name = m.name.trim();
      g.seats[i].botControl = false;
      reconnected = g.stage !== "lobby";
    } else {
      i = g.seats.indexOf(null);
      if (i < 0 || g.stage !== "lobby") return reject("اتاق پر است");
      if (g.seats.some((p) => p?.name === m.name.trim()))
        return reject("نام تکراری است");
      const token = randomBytes(24).toString("hex");
      g.seats[i] = {
        name: m.name.trim(),
        playerId: m.playerId,
        sent: 0,
        token,
        isBot: false,
        botControl: false,
      };
      if (!g.hostToken) g.hostToken = token;
    }
    ws.room = g;
    ws.i = i;
    g.seats[i].ws = ws;
    send(ws, { type: "joined", token: g.seats[i].token, code: g.code });
    if (reconnected) {
      broadcast(g, {
        type: "notice",
        text: `«${g.seats[i].name}» دوباره متصل شد`,
      });
    }
    update(g);
  });
});

setInterval(() => {
  for (const ws of hub.clients) {
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
  for (const [code, g] of rooms)
    if (!hasConnectedHuman(g) && Date.now() - g.touch > 900000)
      rooms.delete(code);
}, 12000).unref();

server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () =>
  console.log("EAD Hokm V1.7 http://127.0.0.1:" + server.address().port),
);
