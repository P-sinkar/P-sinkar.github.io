// Reads recent games straight from Chess.com's public API into the browser (no login needed for public games).
import { parseGame } from './pgn.js';

async function getJson(url, fetchFn) {
  let res;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(30000), credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (e) {
    throw new Error('Could not reach Chess.com, or it refused the request. Try again in a minute, or download your games there and use Add PGN.');
  }
  if (res.status === 404) throw new Error('Chess.com could not find that username.');
  if (res.status === 429) throw new Error('Chess.com is rate-limiting requests. Wait a minute and try again.');
  if (!res.ok) throw new Error('Chess.com returned HTTP ' + res.status + '.');
  return res.json();
}

/**
 * Newest-first walk through the monthly archives until `maxGames` new games have been collected.
 * @returns {{games: object[], known: number, scanned: number}}
 */
// The id a Chess.com game url maps to (same scheme as the id read from a PGN's Link tag).
function idFromUrl(url) {
  const m = String(url || '').match(/chess\.com\/game\/(live|daily)\/(\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9a-z-])/i);
  return m ? `cc-${m[1][0].toLowerCase()}-${m[2].toLowerCase()}` : null;
}

// maxGames: 0 means no limit. isKnownId(id) is a cheap check done before a game's PGN is even parsed.
async function fetchRecentGames({ username, months, timeClasses, maxGames, isKnown, isKnownId, onProgress, fetchFn = fetch, now = new Date() }) {
  const cap = maxGames > 0 ? maxGames : Infinity;
  const user = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,50}$/.test(user)) throw new Error('That does not look like a Chess.com username.');
  const base = 'https://api.chess.com/pub/player/' + user;
  const data = await getJson(base + '/games/archives', fetchFn);
  const archives = (data.archives || []).filter((u) => /^https:\/\/api\.chess\.com\/pub\/player\/[a-z0-9_-]+\/games\/\d{4}\/\d{2}$/.test(u));
  const games = [];
  let known = 0;
  let scanned = 0;
  // "Last N months" means calendar months, counting this one. (Archives only exist for months with games.)
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (Math.max(1, months) - 1), 1));
  const firstKey = first.getUTCFullYear() * 12 + first.getUTCMonth();
  const picks = archives
    .filter((u) => { const m = u.match(/(\d{4})\/(\d{2})$/); return m && (+m[1] * 12 + (+m[2] - 1)) >= firstKey; })
    .reverse();
  for (let i = 0; i < picks.length; i++) {
    if (onProgress) onProgress(`Reading ${picks[i].slice(-7)} (${i + 1}/${picks.length})…`);
    const month = await getJson(picks[i], fetchFn);
    const list = (month.games || []).filter((g) => g && g.pgn).sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
    for (const g of list) {
      if (g.rules && g.rules !== 'chess') continue;
      if (timeClasses.length && !timeClasses.includes(g.time_class)) continue;
      scanned++;
      const urlId = idFromUrl(g.url);
      if (urlId && isKnownId && isKnownId(urlId)) { known++; continue; } // seen before: skip without parsing
      let game;
      try { game = parseGame(g.pgn); } catch (_) { continue; }
      // The API's own url carries the classic numeric id even when the PGN link is a UUID: prefer it.
      const um = String(g.url || '').match(/chess\.com\/game\/(live|daily)\/(\d+)\b/i);
      if (um) game.id = `cc-${um[1][0].toLowerCase()}-${um[2]}`;
      if (isKnown(game.id, game)) { known++; continue; }
      games.push(game);
      if (games.length >= cap) return { games, known, scanned };
    }
  }
  return { games, known, scanned };
}

export { fetchRecentGames };
