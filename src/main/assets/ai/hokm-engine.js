/* Shared, public-information Hokm engine (WebView + Node). Cards are 0–51. */
(function (root) {
  'use strict';
  const suit = c => Math.floor(c / 13), rank = c => c % 13;
  const levels = { normal: 0, pro: 4, master: 16 };
  const maxTarget = 7;
  const validTarget = x => Number.isInteger(x) && x >= 1 && x <= maxTarget;
  const targets = Array.from({length: maxTarget}, (_, i) => i + 1);
  const validLevel = x => Object.prototype.hasOwnProperty.call(levels, x);
  function legal(hand, trick) {
    if (!trick.length) return hand;
    const lead = suit(trick[0].c), follow = hand.filter(c => suit(c) === lead);
    return follow.length ? follow : hand;
  }
  const power = (c, lead, trump) => rank(c) + (suit(c) === trump ? 30 : suit(c) === lead ? 15 : 0);
  function winner(trick, trump) {
    const lead = suit(trick[0].c);
    return trick.reduce((a, b) => power(b.c, lead, trump) > power(a.c, lead, trump) ? b : a);
  }
  function result(tricks, hakem) {
    const team = tricks[0] >= 7 ? 0 : 1;
    const dethroned = team !== hakem % 2;
    return {team, points: tricks[1 - team] ? 1 : dethroned ? 3 : 2, nextHakem: (hakem + Number(dethroned)) % 4};
  }
  function chooseTrump(hand, level) {
    if (level === undefined) level = 'pro';
    const scores = targets.slice(0, 4).map((_, k) => {
      const cards = hand.filter(c => suit(c) === k);
      if (!levels[level]) return cards.length * 10 + cards.reduce((a, c) => a + rank(c), 0);
      return cards.length * 7 + cards.reduce((a, c) => a + rank(c) * .25 + Math.max(0, rank(c) - 8) * 1.6 + Number(cards.includes(c - 1) && rank(c) > 0), 0)
        + 1.5 * new Set(hand.filter(c => suit(c) !== k).map(suit)).size;
    });
    return scores.indexOf(Math.max.apply(null, scores));
  }
  // A void is proven only when a player fails to follow the led suit.
  function infer(view) {
    const seen = new Set(view.hand), left = [13, 13, 13, 13];
    const voids = [0, 0, 0, 0];
    const all = view.history.concat([view.trick]);
    for (let i = 0; i < all.length; i++) {
      const t = all[i];
      if (!t.length) continue;
      const lead = suit(t[0].c);
      for (let j = 0; j < t.length; j++) {
        const card = t[j];
        seen.add(card.c);
        left[card.p]--;
        if (suit(card.c) !== lead) voids[card.p] |= 1 << lead;
      }
    }
    left[view.player] = 0;
    const unknown = [];
    for (let c = 0; c < 52; c++) if (!seen.has(c)) unknown.push(c);
    return {left, voids, unknown};
  }
  function shuffle(a, rng) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }
  // Randomized bipartite matching of unknown cards to remaining seat slots.
  // Samples obey all voids and counts; they are not claimed to be uniform.
  function sample(view, model, rng) {
    const slots = [];
    model.left.forEach((count, p) => { for (let i = 0; i < count; i++) slots.push(p); });
    if (slots.length !== model.unknown.length) return null;
    shuffle(slots, rng);
    const assigned = slots.map(() => -1);
    function place(c, seen) {
      for (let i = 0; i < slots.length; i++) {
        if (seen[i] || model.voids[slots[i]] & (1 << suit(c))) continue;
        seen[i] = true;
        if (assigned[i] < 0 || place(assigned[i], seen)) {
          assigned[i] = c;
          return true;
        }
      }
      return false;
    }
    const unknown = shuffle(model.unknown.slice(), rng);
    for (let i = 0; i < unknown.length; i++) if (!place(unknown[i], [])) return null;
    const hands = [[], [], [], []];
    hands[view.player] = view.hand.slice();
    assigned.forEach((c, i) => hands[slots[i]].push(c));
    return hands;
  }
  function preference(c, v, m) {
    const player = v.player, trick = v.trick, trump = v.trump, hand = v.hand;
    const k = suit(c), r = rank(c), isTrump = k === trump;
    const cost = r * .11 + Number(isTrump) * 1.5;
    const cur = trick.length ? winner(trick, trump) : null;
    const lead = trick.length ? suit(trick[0].c) : k;
    const wp = winner(trick.concat([{p: player, c: c}]), trump);
    const remaining = Array.from({length: 3 - trick.length}, (_, i) => (player + i + 1) % 4);
    const enemies = remaining.filter(p => (p ^ player) & 1);
    const vulnerable = enemies.some(p => m.unknown.some(x =>
      !(m.voids[p] & (1 << suit(x))) && power(x, lead, trump) > power(wp.c, lead, trump)));
    const short = hand.filter(x => suit(x) === k).length === 1 && !isTrump;
    let utility = -cost + Number(short) * .45;
    if (!((wp.p ^ player) & 1)) utility += vulnerable ? 2.3 : 6;
    if (cur && cur.p === (player ^ 2) && wp.p === player) utility -= 1.6;
    if (!cur && isTrump && !vulnerable && hand.filter(x => suit(x) === trump).length >= 3) utility += 1.4;
    if (!cur && (m.voids[player ^ 2] & (1 << k)) && !isTrump && r < 6) utility += .8;
    return utility;
  }
  function rollout(view, hidden, first) {
    const hands = hidden.map(h => h.slice()), tricks = view.tricks.slice();
    let trick = view.trick.slice(), p = view.player, c = first;
    while (c !== undefined) {
      hands[p].splice(hands[p].indexOf(c), 1);
      trick.push({p,c});
      if (trick.length === 4) {
        p = winner(trick, view.trump).p;
        tricks[p % 2]++;
        if (tricks[p % 2] === 7) break;
        trick = [];
      } else p = (p + 1) % 4;
      const moves = legal(hands[p], trick);
      const cost = x => rank(x) + Number(suit(x) === view.trump) * 14;
      const ordered = moves.slice().sort((a,b) => cost(a) - cost(b));
      c = ordered[0];
      if (!trick.length) {
        const ace = ordered.find(x => rank(x) === 12 && suit(x) !== view.trump);
        if (ace !== undefined) c = ace;
      } else {
        const w = winner(trick, view.trump), lead = suit(trick[0].c);
        if ((w.p ^ p) & 1) {
          const winning = ordered.find(x => power(x, lead, view.trump) > power(w.c, lead, view.trump));
          if (winning !== undefined) c = winning;
        }
      }
    }
    const ours = view.player % 2, theirs = 1 - ours;
    const r = result(tricks, view.hakem);
    const match = ((view.rounds && view.rounds[r.team]) || 0) + r.points >= (view.target || maxTarget);
    return (r.team === ours ? 1 : -1) * (4 + r.points * .6 + Number(match) * 1.5) + .1 * (tricks[ours] - tricks[theirs]);
  }
  function choose(view, level, rng) {
    if (level === undefined) level = 'pro';
    if (rng === undefined) rng = Math.random;
    const moves = legal(view.hand, view.trick);
    if (moves.length <= 1) return moves[0];
    const model = infer(view), budget = validLevel(level) ? levels[level] : levels.pro;
    const sims = [];
    for (let i = 0; i < budget; i++) {
      const deal = sample(view, model, rng);
      if (deal) sims.push(deal);
    }
    let choice, best = -Infinity;
    for (let i = 0; i < moves.length; i++) {
      const c = moves[i];
      const heuristic = preference(c, view, model);
      const score = sims.length ? heuristic * (level === 'master' ? .24 : .42)
        + sims.reduce((sum, deal) => sum + rollout(view, deal, c), 0) / sims.length : heuristic;
      if (score > best) { best = score; choice = c; }
    }
    return choice;
  }
  const api = {suit, rank, legal, power, winner, result, chooseTrump, choose, infer, sample, validTarget, targets, maxTarget, validLevel};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Hokm = api;
})(typeof globalThis === 'object' ? globalThis : this);
