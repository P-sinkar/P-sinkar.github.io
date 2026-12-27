// PGN splitting / parsing. Uses chess.js only to validate and replay moves.
import { sha1 } from './sha1.js';
import { Chess } from '../../vendor/chess.mjs';

function splitGames(text) {
  const t = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const parts = t.split(/^(?=\[Event\s+")/m).map((s) => s.trim()).filter((s) => /\S/.test(s));
  return parts;
}

function parseHeaders(chunk) {
  const headers = {};
  const re = /^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm;
  let m;
  while ((m = re.exec(chunk))) headers[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
  return headers;
}

function movetextOf(chunk) {
  return chunk.replace(/^\[\w+\s+"(?:[^"\\]|\\.)*"\]\s*$/gm, '').trim();
}

// Returns [{ san, clk }] and the result token found in the movetext (if any).
function tokenizeMovetext(text) {
  const moves = [];
  let result = null;
  let i = 0;
  const n = text.length;
  let depth = 0; // variation depth
  while (i < n) {
    const c = text[i];
    if (c === '{') {
      const end = text.indexOf('}', i + 1);
      const body = text.slice(i + 1, end === -1 ? n : end);
      i = end === -1 ? n : end + 1;
      if (depth === 0 && moves.length) {
        const m = body.match(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/);
        if (m) moves[moves.length - 1].clk = (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
      }
    } else if (c === ';') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? n : end + 1;
    } else if (c === '(') { depth++; i++; }
    else if (c === ')') { depth = Math.max(0, depth - 1); i++; }
    else if (/\s/.test(c)) i++;
    else {
      let j = i;
      while (j < n && !/[\s{(;)]/.test(text[j])) j++;
      const tok = text.slice(i, j);
      i = j;
      if (depth > 0) continue;
      if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') { result = tok; continue; }
      if (/^\$\d+$/.test(tok)) continue;
      const stripped = tok.replace(/^\d+\.+/, '');
      if (!stripped) continue; // bare move number such as "12." or "12..."
      if (/^\d+\.*$/.test(tok)) continue;
      const san = stripped.replace(/[!?]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
      if (san) moves.push({ san, clk: null });
    }
  }
  return { moves, result };
}

function timeClassOf(tc) {
  if (!tc || tc === '-') return 'unknown';
  if (tc.includes('/')) return 'daily';
  const base = parseInt(tc.split('+')[0], 10);
  if (!Number.isFinite(base)) return 'unknown';
  if (base < 180) return 'bullet';
  if (base < 600) return 'blitz';
  if (base <= 3600) return 'rapid';
  return 'classical';
}

function gameIdOf(headers, sanList) {
  const link = headers.Link || headers.Site || '';
  // Chess.com links end in a number (older games) or a full UUID (newer games). Keep the whole thing:
  // cutting a UUID at its first non-digit makes different games share an id.
  let m = link.match(/chess\.com\/game\/(live|daily)\/(\d+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9a-z-])/i);
  if (m) return `cc-${m[1][0].toLowerCase()}-${m[2].toLowerCase()}`;
  m = link.match(/lichess\.org\/([A-Za-z0-9]{8})/);
  if (m) return `li-${m[1]}`;
  const key = [headers.White, headers.Black, headers.Date, headers.UTCDate, headers.UTCTime, headers.StartTime, headers.Result, sanList.join(' ')].join('|');
  return 'h-' + sha1(key).slice(0, 12);
}

// Same game, however it was exported: players + day + result + the opening moves.
// (The link format differs between Chess.com exports, so it cannot be used to tell games apart.)
function fingerprint(white, black, date, result, sans) {
  const key = [white, black, String(date || '').slice(0, 10), result, (sans || []).slice(0, 30).join(' ')]
    .map((x) => String(x == null ? '' : x).toLowerCase()).join('|');
  return sha1(key).slice(0, 16);
}

function openingFrom(headers) {
  if (headers.Opening) return headers.Opening;
  const url = headers.ECOUrl || '';
  const m = url.match(/\/openings\/([^/?#]+)/);
  if (m) {
    let slug = m[1].replace(/-\d+\.(\.\.)?.*$/, ''); // chess.com appends the move list: "...-3.Bb5-a6"
    slug = slug.replace(/-/g, ' ').trim();
    if (slug) return slug;
  }
  return headers.ECO || '';
}

function isoDate(headers) {
  const d = (headers.UTCDate || headers.Date || '').replace(/\./g, '-');
  const t = headers.UTCTime || headers.EndTime || headers.StartTime || '00:00:00';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  return `${d}T${/^\d{2}:\d{2}:\d{2}$/.test(t) ? t : '00:00:00'}`;
}

function metaOf(headers, startFen) {
  return {
    white: headers.White || '?',
    black: headers.Black || '?',
    whiteElo: parseInt(headers.WhiteElo, 10) || null,
    blackElo: parseInt(headers.BlackElo, 10) || null,
    result: headers.Result || '*',
    date: isoDate(headers),
    event: headers.Event || '',
    site: headers.Site || '',
    link: /^https?:\/\//.test(headers.Link || '') ? headers.Link : (/^https?:\/\//.test(headers.Site || '') ? headers.Site : ''),
    timeControl: headers.TimeControl || '',
    timeClass: timeClassOf(headers.TimeControl),
    termination: headers.Termination || '',
    eco: headers.ECO || '',
    opening: openingFrom(headers),
    startFen: startFen || null,
  };
}

// Parse one chunk of PGN text into a validated game. Throws Error with a readable message on failure.
function parseGame(chunk) {
  const headers = parseHeaders(chunk);
  const variant = (headers.Variant || '').toLowerCase();
  if (variant && !['standard', 'chess', 'from position'].includes(variant)) {
    throw new Error(`Unsupported variant "${headers.Variant}"`);
  }
  let startFen = null;
  if (headers.SetUp === '1' && headers.FEN) startFen = headers.FEN;
  const { moves: raw, result } = tokenizeMovetext(movetextOf(chunk));
  if (!raw.length) throw new Error('No moves found');
  let chess;
  try { chess = new Chess(startFen || undefined); } catch (e) { throw new Error('Bad starting FEN'); }
  const moves = [];
  for (let i = 0; i < raw.length; i++) {
    let mv;
    try { mv = chess.move(raw[i].san); } catch (e) { mv = null; }
    if (!mv) throw new Error(`Illegal or unreadable move "${raw[i].san}" at ply ${i + 1}`);
    moves.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), clk: raw[i].clk });
  }
  if (!headers.Result && result) headers.Result = result;
  const id = gameIdOf(headers, moves.map((m) => m.san));
  const meta = metaOf(headers, startFen);
  const fp = fingerprint(meta.white, meta.black, meta.date, meta.result, moves.map((m) => m.san));
  return { id, fp, headers, startFen, moves, meta, pgn: chunk.trim() + '\n' };
}

// Parse every game in a text blob. Returns { games, errors: [{ index, message }] }.
function parseAll(text) {
  const games = [];
  const errors = [];
  const chunks = splitGames(text);
  chunks.forEach((chunk, index) => {
    try { games.push(parseGame(chunk)); } catch (e) { errors.push({ index, message: e.message }); }
  });
  return { games, errors };
}

export { parseGame, parseAll };
