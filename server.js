// EAD Hokm V1.0 — single-process authoritative table server (Render-ready)
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  { randomInt, randomBytes } = require("node:crypto"),
  { WebSocketServer } = require("ws");

const assets = path.join(__dirname, "src/main/assets");
const server = http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const home = url === "/" || url === "/index.html";
  if (url === "/online.js") {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    return fs.createReadStream(path.join(assets, "online.js")).pipe(res);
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

const hub = new WebSocketServer({ server, path: "/room", maxPayload: 2048 }),
  rooms = new Map();

const suit = (c) => Math.floor(c / 13),
  rank = (c) => c % 13,
  send = (ws, data) => {
    if (ws?.readyState === 1) ws.send(JSON.stringify(data));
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
const full = (g) => g.seats.filter((p) => p?.ws?.readyState === 1).length === 4;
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
    people: g.seats.map((x) => x?.name),
    present: g.seats.map((x) => !!x?.ws),
    hand: g.hands?.[i] || [],
    counts: g.hands ? g.hands.map((h) => h.length) : [0, 0, 0, 0],
  };
}
function update(g) {
  g.rev++;
  g.touch = Date.now();
  g.seats.forEach((p, i) => {
    if (p?.ws) send(p.ws, payload(g, i));
  });
}
function sendState(g, i) {
  const p = g.seats[i];
  if (p?.ws) send(p.ws, payload(g, i));
}

// Step 1: Room host (seat 0) deals ONE face-up card at a time starting from seat 1 (right of host) until an Ace appears.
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
    if (!full(g)) {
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
}

function action(g, i, m) {
  if (m.kind === "chat") {
    const canChat =
      g.stage === "end" ||
      g.stage === "collect" ||
      (g.stage === "play" && g.trick.length === 0);
    if (!canChat) return;
    if (typeof m.text !== "string" || !m.text.trim() || m.text.length > 160)
      return;
    const p = g.seats[i];
    if (Date.now() - p.sent < 600) return;
    p.sent = Date.now();
    broadcast(g, { type: "chat", name: p.name, text: m.text.trim() });
    return;
  }
  if (!full(g)) {
    sendState(g, i);
    return;
  }
  if (g.stage === "lobby" && m.kind === "begin" && i === 0) {
    return startHakemDraw(g);
  }
  if (g.stage === "end" && m.kind === "next" && !g.ready.includes(i)) {
    g.ready.push(i);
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
  const h = g.hands?.[i] || [];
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
    const c = m.c;
    if (!h.includes(c)) {
      sendState(g, i);
      return;
    }
    if (g.trick.length) {
      const lead = suit(g.trick[0].c);
      if (suit(c) !== lead && h.some((x) => suit(x) === lead)) {
        sendState(g, i);
        return;
      }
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
          g.trick = [];
        }
        update(g);
      }, 1050);
    }
    return update(g);
  }
  sendState(g, i);
}

function detach(ws, quit = false) {
  const g = ws.room;
  if (!g) return;
  ws.room = null;
  const seat = g.seats[ws.i];
  if (seat?.ws !== ws) return;
  seat.ws = null;
  if (g.stage === "lobby" && quit) g.seats[ws.i] = null;
  if (quit && g.stage !== "lobby") {
    broadcast(g, {
      type: "error",
      text: "یکی از بازیکنان خارج شد؛ میز بسته شد.",
    });
    rooms.delete(g.code);
    for (const p of g.seats) if (p?.ws) p.ws.close();
    return;
  }
  if (g.stage === "lobby" && !quit)
    setTimeout(() => {
      if (g.stage === "lobby" && g.seats[ws.i] === seat && !seat.ws) {
        g.seats[ws.i] = null;
        update(g);
      }
    }, 30000);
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
    if (Date.now() - windowStart > 1000) {
      count = 0;
      windowStart = Date.now();
    }
    if (++count > 18) return ws.close();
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
    let g = rooms.get(m.code);
    if (!m.code && !m.token) {
      if (rooms.size >= 500) return reject("سرور پر است");
      let code;
      do {
        code = String(randomInt(100000, 1000000));
      } while (rooms.has(code));
      g = {
        code,
        target:
          Number.isInteger(m.target) && m.target >= 1 && m.target <= 21
            ? m.target
            : 7,
        stage: "lobby",
        seats: Array(4).fill(null),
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
    if (m.token) {
      i = g.seats.findIndex((x) => x && x.token === m.token);
      if (i < 0) return reject("نشست منقضی شده است");
      g.seats[i].ws?.close();
    } else {
      i = g.seats.indexOf(null);
      if (i < 0 || g.stage !== "lobby") return reject("اتاق پر است");
      if (g.seats.some((p) => p?.name === m.name.trim()))
        return reject("نام تکراری است");
      g.seats[i] = {
        name: m.name.trim(),
        sent: 0,
        token: randomBytes(24).toString("hex"),
      };
    }
    ws.room = g;
    ws.i = i;
    g.seats[i].ws = ws;
    send(ws, { type: "joined", token: g.seats[i].token, code: g.code });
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
    if (!g.seats.some((p) => p?.ws) && Date.now() - g.touch > 900000)
      rooms.delete(code);
}, 15000).unref();

server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () =>
  console.log("EAD Hokm V1.0 http://127.0.0.1:" + server.address().port),
);
