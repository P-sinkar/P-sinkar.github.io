// Cross-game statistics for the dashboard and the practice pool.

function nameSet(usernames) {
  return new Set((usernames || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean));
}

// If the user hasn't told us who they are, guess: the name that appears in the most games.
function detectMe(entries) {
  const count = new Map();
  for (const e of entries) {
    for (const n of [e.white, e.black]) {
      const k = String(n).toLowerCase();
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  let best = null; let bestN = 0;
  for (const [k, n] of count) if (n > bestN) { best = k; bestN = n; }
  return best && bestN >= 2 && bestN >= entries.length * 0.5 ? best : null;
}

function resolveMe(entries, usernames) {
  const names = nameSet(usernames);
  let detected = null;
  if (!names.size) {
    detected = detectMe(entries);
    if (detected) names.add(detected);
  }
  return { names, detected };
}

function mySide(e, names) {
  if (names.has(String(e.white).toLowerCase())) return 'w';
  if (names.has(String(e.black).toLowerCase())) return 'b';
  return null;
}

function outcome(result, side) {
  if (result === '1/2-1/2') return 'draw';
  if (result === '1-0') return side === 'w' ? 'win' : 'loss';
  if (result === '0-1') return side === 'b' ? 'win' : 'loss';
  return null;
}

const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);

function dashboard(entries, usernames, opts = {}) {
  const { names, detected } = resolveMe(entries, usernames);
  const mine = [];
  const cutoff = opts.days ? new Date(Date.now() - opts.days * 86400000).toISOString().slice(0, 10) : null;
  for (const e of entries) {
    const side = mySide(e, names);
    if (!side) continue;
    if (opts.timeClass && e.timeClass !== opts.timeClass) continue;
    if (opts.side && opts.side !== side) continue;
    if (cutoff && (e.date || '').slice(0, 10) < cutoff) continue;
    const s = e.summary;
    const oc = outcome(e.result, side);
    mine.push({
      id: e.id,
      date: e.date,
      side,
      opp: side === 'w' ? e.black : e.white,
      oppElo: side === 'w' ? e.blackElo : e.whiteElo,
      myElo: side === 'w' ? e.whiteElo : e.blackElo,
      outcome: oc,
      acc: s.accuracy[side],
      counts: s.counts[side],
      phases: s.phases[side],
      timeClass: e.timeClass,
      opening: e.opening || e.eco || 'Unknown opening',
      eval20: s.winAt20 === null ? null : (side === 'w' ? s.winAt20 : 100 - s.winAt20),
      plies: Math.ceil(s.plies / 2),
      termination: e.termination,
    });
  }
  mine.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const total = { games: mine.length, wins: 0, draws: 0, losses: 0 };
  for (const g of mine) { if (g.outcome === 'win') total.wins++; else if (g.outcome === 'draw') total.draws++; else if (g.outcome === 'loss') total.losses++; }
  const decided = total.wins + total.draws + total.losses;
  total.scorePct = decided ? r1(((total.wins + total.draws / 2) / decided) * 100) : null;
  total.avgAccuracy = r1(avg(mine.map((g) => g.acc).filter((x) => x !== null)));

  const group = (keyFn) => {
    const m = new Map();
    for (const g of mine) {
      const k = keyFn(g);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(g);
    }
    return m;
  };
  const summarizeGroup = (gs) => {
    const w = gs.filter((g) => g.outcome === 'win').length;
    const d = gs.filter((g) => g.outcome === 'draw').length;
    const l = gs.filter((g) => g.outcome === 'loss').length;
    const decidedN = w + d + l;
    return {
      games: gs.length, wins: w, draws: d, losses: l,
      scorePct: decidedN ? r1(((w + d / 2) / decidedN) * 100) : null,
      avgAccuracy: r1(avg(gs.map((g) => g.acc).filter((x) => x !== null))),
      avgEval20: r1(avg(gs.map((g) => g.eval20).filter((x) => x !== null))),
    };
  };

  const byColor = {};
  for (const [k, gs] of group((g) => g.side)) byColor[k === 'w' ? 'white' : 'black'] = summarizeGroup(gs);
  const byTimeClass = [...group((g) => g.timeClass)].map(([k, gs]) => ({ timeClass: k, ...summarizeGroup(gs) }))
    .sort((a, b) => b.games - a.games);

  // Per-phase accuracy of play.
  const phases = {};
  for (const ph of ['opening', 'middlegame', 'endgame']) {
    let n = 0; let loss = 0; let bad = 0;
    for (const g of mine) { const p = g.phases[ph]; n += p.n; loss += p.loss; bad += p.bad; }
    phases[ph] = { moves: n, avgLoss: n ? r1(loss / n) : null, badMoves: bad, badPer100: n ? r1((bad / n) * 100) : null };
  }

  const classTotals = { best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
  for (const g of mine) for (const k of Object.keys(classTotals)) classTotals[k] += g.counts[k] || 0;
  const perGame = (k) => (mine.length ? r1(classTotals[k] / mine.length) : null);

  const openings = [...group((g) => g.side + '|' + g.opening)].map(([k, gs]) => ({
    opening: gs[0].opening,
    color: gs[0].side === 'w' ? 'White' : 'Black',
    ...summarizeGroup(gs),
  })).sort((a, b) => b.games - a.games || (a.scorePct || 0) - (b.scorePct || 0));
  for (const o of openings) {
    o.flag = o.games >= 3 && ((o.scorePct !== null && o.scorePct < 40) || (o.avgEval20 !== null && o.avgEval20 < 42)) ? 'needs-work' : null;
  }

  const trend = mine.filter((g) => g.acc !== null).map((g) => ({ id: g.id, date: g.date, acc: g.acc, outcome: g.outcome, elo: g.myElo, side: g.side, opp: g.opp }));

  return {
    me: [...names],
    detected,
    total,
    byColor,
    byTimeClass,
    phases,
    perGame: { blunders: perGame('blunder'), mistakes: perGame('mistake'), inaccuracies: perGame('inaccuracy') },
    classTotals,
    openings: openings.slice(0, 40),
    trend,
    filtered: !!(opts.timeClass || opts.side || opts.days),
    skipped: entries.length - mine.length,
  };
}

function practicePool(entries, usernames, limit = 80) {
  const { names } = resolveMe(entries, usernames);
  const out = [];
  for (const e of entries) {
    const side = mySide(e, names);
    if (!side) continue;
    for (const k of e.summary.keyMoves[side]) {
      out.push({
        key: e.id + ':' + k.ply,
        gameId: e.id,
        date: e.date,
        opp: side === 'w' ? e.black : e.white,
        opening: e.opening || e.eco || '',
        side,
        ...k,
      });
    }
  }
  out.sort((a, b) => b.loss - a.loss);
  return out.slice(0, limit);
}

export { dashboard, practicePool, resolveMe, mySide, outcome };
