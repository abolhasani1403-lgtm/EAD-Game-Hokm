const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {mkdtempSync, rmSync, readFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {spawn} = require('node:child_process');
const {createServer} = require('node:net');
const {setTimeout: sleep} = require('node:timers/promises');
const WS = require('ws');
const Hokm = require('../src/main/assets/ai/hokm-engine');
const {createRegistry} = require('../profile-registry');

function random(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hokm-v17-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('strict targets, following suit, trump, scoring and rotation', () => {
  assert.deepEqual(Hokm.targets, [1, 2, 3, 4, 5, 6, 7]);
  Hokm.targets.forEach(x => assert.ok(Hokm.validTarget(x)));
  for (const x of [0, 8, 21, 3.5, '7', null, Infinity]) assert.ok(!Hokm.validTarget(x));
  const trick = [{p:0,c:12}, {p:1,c:13}, {p:2,c:38}, {p:3,c:0}];
  assert.deepEqual(Hokm.legal([1,18,40], trick), [1]);
  assert.equal(Hokm.winner(trick, 1).p, 1);
  assert.equal(Hokm.winner(trick, 3).p, 0);
  assert.deepEqual(Hokm.result([7,0], 2), {team:0,points:2,nextHakem:2});
  assert.deepEqual(Hokm.result([7,0], 3), {team:0,points:3,nextHakem:0});
  assert.deepEqual(Hokm.result([4,7], 1), {team:1,points:1,nextHakem:1});
});

test('public-only sampling follows observed voids and preserves deck and seat counts', () => {
  const deck = Array.from({length:52}, (_,i) => i);
  const history = [[{p:0,c:12},{p:1,c:13},{p:2,c:0},{p:3,c:1}]];
  const hand = [2,4,6,15,16,28,29,32,34,39,43,49];
  const view = {player:0, hand, history, trick:[], trump:1, tricks:[1,0], hakem:0, rounds:[0,0], target:7};
  const model = Hokm.infer(view);
  assert.deepEqual(model.voids, [0,1,0,0]);
  for (let seed=1; seed<=20; seed++) {
    const deal = Hokm.sample(view, model, random(seed));
    assert.deepEqual(deal.map(h => h.length), [12,12,12,12]);
    assert.ok(deal[1].every(c => c >= 13));
    assert.deepEqual([...deal.flat(), ...history.flat().map(x=>x.c)].sort((a,b)=>a-b), deck);
  }
  for (const level of ['normal','pro','master']) {
    const expected = Hokm.choose(view, level, random(2));
    assert.ok(hand.includes(expected));
    const poisoned = {...view, get hands() { throw new Error('private hands read'); }, get deck() { throw new Error('deck read'); }};
    assert.equal(Hokm.choose(poisoned, level, random(2)), expected);
  }
});

test('SQLite profile survives restart and renames without transferring ownership', t => {
  const file = join(temporary(t), 'profiles.sqlite');
  const id = randomUUID(), secret = randomUUID();
  let db = createRegistry(file);
  assert.equal(db.verify(id, secret, 'first'), true);
  db.close();
  db = createRegistry(file);
  assert.equal(db.verify(id, randomUUID(), 'different owner'), false);
  assert.equal(db.verify(id, secret, 'renamed'), true);
  db.close();
  assert.ok(!readFileSync(file).includes(secret));
});

async function waitFor(f, ms = 5000) {
  const stop = Date.now() + ms;
  do {
    const result = await f();
    if (result) return result;
    await sleep(18);
  } while (Date.now() < stop);
  throw new Error('Timed out waiting for game event');
}

async function freePort() {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const {port} = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('online: assets, strict room targets, identity, reconnect, bot play and match completion', {timeout:105000}, async t => {
  const dir = temporary(t);
  const port = await freePort();
  const proc = spawn(process.execPath, ['server.js'], {env:{...process.env, PORT:String(port), HOKM_PROFILE_DB:join(dir, 'profiles.sqlite')}, stdio:'ignore'});
  t.after(() => proc.kill());
  const base = `http://127.0.0.1:${port}`;
  await waitFor(() => fetch(base).then(r => r.ok).catch(() => false));
  for (const asset of ['/','/online.js','/profile.js','/ai/hokm-engine.js','/network.css','/court/KS.webp']) {
    const response = await fetch(base+asset);
    assert.equal(response.status, 200, asset);
    assert.ok((await response.arrayBuffer()).byteLength > 100, asset);
  }
  const online = async m => {
    const ws = new WS(base.replace('http:', 'ws:') + '/room');
    const client = {ws, send(msg) { ws.send(JSON.stringify(msg)); }};
    t.after(() => ws.terminate());
    ws.on('message', buf => { const msg = JSON.parse(buf); client[msg.type] = msg; });
    await new Promise((resolve, reject) => {ws.once('open', resolve); ws.once('error', reject);});
    client.send({kind:'join', ...m});
    return client;
  };
  const host = {name:'Host', playerId:randomUUID(), credential:randomUUID()};
  for (const target of [undefined,0,8,21,2.5,'7',null]) {
    const bad = await online({...host,create:true,target});
    assert.match((await waitFor(() => bad.error)).text, /۱ و ۷/);
  }
  const seven = await online({...host,create:true,target:7});
  assert.equal((await waitFor(() => seven.state)).target, 7);
  const a = await online({...host,create:true,target:1});
  assert.equal((await waitFor(() => a.state)).target, 1);
  const {code,token} = a.joined;
  const duplicate = await online({...host,code});
  await waitFor(() => duplicate.error);
  const impersonator = await online({...host,code,token,credential:randomUUID()});
  await waitFor(() => impersonator.error);
  const replaced = await online({...host,code,token,name:'Renamed'});
  const resumed = await waitFor(() => replaced.state);
  assert.equal(resumed.me, a.state.me);
  assert.equal(resumed.people[resumed.me], 'Renamed');
  const guest = await online({name:'Guest', playerId:randomUUID(), credential:randomUUID(), code});
  const joined = await waitFor(() => guest.state);
  assert.equal(joined.target, 1);
  replaced.send({kind:'begin',fillBots:true});
  const clients = [replaced, guest];
  const last = new Map();
  let sawTrump = false, sawPlay = false, sawPrivateHands = false, sawBotPlay = false;
  const end = await waitFor(() => {
    for (const client of clients) {
      const st = client.state;
      if (!st) continue;
      if (st.stage === 'end') return st;
      assert.ok(!('hands' in st) && !('deck' in st));
      assert.equal(st.hand.length, st.counts[st.me]);
      if (st.stage === 'trump') sawTrump = true;
      if (st.stage === 'play') {
        sawPlay = true;
        sawBotPlay ||= st.trick.some(x => st.isBot[x.p]);
        if (replaced.state.rev === guest.state.rev && replaced.state.hand.length && guest.state.hand.length) {
          assert.ok(!replaced.state.hand.some(c=>guest.state.hand.includes(c)));
          sawPrivateHands = true;
        }
      }
      if (st.turn !== st.me || last.get(client) === st.rev) continue;
      last.set(client, st.rev);
      if (st.stage === 'trump') client.send({kind:'trump', k:Hokm.chooseTrump(st.hand), rev:st.rev});
      if (st.stage === 'play') client.send({kind:'play', c:Hokm.legal(st.hand, st.trick)[0], rev:st.rev});
    }
    return false;
  }, 95000);
  assert.equal(end.over, true);
  assert.ok(Math.max(...end.rounds) >= 1 && Math.max(...end.tricks) === 7);
  assert.ok(sawTrump && sawPlay && sawPrivateHands && sawBotPlay);
});
