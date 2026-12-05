// Pure scoring and formatting helpers. No Firebase here, so it can be tested with plain Node.

export const norm = (s) => String(s || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
export const pDate = (s) => { if (!s) return null; const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const isoDay = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
export const today = () => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); };

export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const fmtDate = (s, yr) => { const d = pDate(s); if (!d) return "TBA"; return MON[d.getMonth()] + " " + d.getDate() + (yr ? ", " + d.getFullYear() : ""); };
export const money = (n) => (n == null ? "—" : "$" + Math.round(n).toLocaleString("en-US"));
export const short = (n) => {
  if (n == null) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(0) + "K";
  return "$" + n;
};
export const ordinal = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const parseMoney = (v) => {
  v = String(v).trim().replace(/[$,\s]/g, ""); if (!v) return null;
  const m = v.match(/^([\d.]+)([kmb])?$/i); if (!m) return NaN;
  let n = parseFloat(m[1]); const u = (m[2] || "").toLowerCase();
  if (u === "k") n *= 1e3; if (u === "m") n *= 1e6; if (u === "b") n *= 1e9;
  return Math.round(n);
};
// Release dates in the film catalog: month and day are enough, the catalog's year fills in.
// Accepts "3/6", "03-06", "Mar 6", "March 6", "6 Mar", "Mar 6, 2026", "3/6/26" and "2026-03-06".
// Returns "YYYY-MM-DD", null for blank, or undefined if it can't be read.
export function parseMonthDay(v, year) {
  v = String(v || "").trim().replace(/(\d)(st|nd|rd|th)\b/gi, "$1"); if (!v) return null;
  let y = year, m, d, x;
  if ((x = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = v.match(/^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2}|\d{4}))?$/))) { m = +x[1]; d = +x[2]; if (x[3]) y = x[3].length === 2 ? 2000 + +x[3] : +x[3]; }
  else {
    const mi = (w) => MONTHS.findIndex((n) => n.toLowerCase().startsWith(w.toLowerCase().slice(0, 3)) && w.length >= 3) + 1;
    if ((x = v.match(/^([a-z]+)\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?$/i))) { m = mi(x[1]); d = +x[2]; if (x[3]) y = +x[3]; }
    else if ((x = v.match(/^(\d{1,2})\s+([a-z]+)\.?,?(?:\s+(\d{4}))?$/i))) { m = mi(x[2]); d = +x[1]; if (x[3]) y = +x[3]; }
  }
  if (!m || !d || !y) return undefined;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1 || dt.getDate() !== d) return undefined; // e.g. Feb 30
  return isoDay(dt);
}
export const parseDate = (v) => {
  v = String(v).trim(); if (!v) return null;
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (m) return m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return y + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0"); }
  const d = new Date(v); if (!isNaN(d)) return isoDay(d);
  return undefined;
};

// Draft order. Each round runs forward (1 to 8) or in reverse (8 to 1). A season can store its
// own pattern in draft.reverse (one true/false per round); without one, rounds alternate (snake).
// Must match isReverse() and turnPlayer() in firestore.rules.
export const isReverse = (reverse, round) => (Array.isArray(reverse) && round < reverse.length ? !!reverse[round] : round % 2 === 1);
export function turnPlayer(order, p, reverse) {
  const n = order.length; const round = Math.floor(p / n); const pos = p % n;
  return isReverse(reverse, round) ? order[n - 1 - pos] : order[pos];
}
// Built-in patterns, for a given number of rounds.
export const ORDER_PRESETS = {
  snake: { label: "Snake", round: (r) => r % 2 === 1 },
  paired: { label: "Paired", round: (r) => Math.floor((r + 1) / 2) % 2 === 1 }, // 1-8, 8-1, 8-1, 1-8, 1-8, 8-1 ...
};
export const presetPattern = (key, rounds) => Array.from({ length: rounds }, (_, r) => ORDER_PRESETS[key].round(r));
// "1-8, 8-1, 8-1, 1-8" for n players.
export const orderLabel = (reverse, rounds, n) => Array.from({ length: rounds }, (_, r) => (isReverse(reverse, r) ? n + "-1" : "1-" + n)).join(", ");
export const totalPicks = (season) => season.players.length * ((season.picksPer || 5) + (season.backupsPer || 0));
export const roleForPick = (season, p) => (Math.floor(p / season.players.length) < (season.picksPer || 5) ? "pick" : "backup");

// Box office lookup: title (normalized) -> gross.
export function grossIndex(rows) { const m = new Map(); (rows || []).forEach((r) => { const k = norm(r.title); if (!m.has(k)) m.set(k, r.gross); }); return m; }
export function filmGross(film, idx) {
  if (!film) return null;
  if (film.grossOverride != null) return film.grossOverride;
  const g = idx.get(norm(film.mojoTitle || film.title));
  return g == null ? null : g;
}
export const isReleased = (film, t = today()) => !!(film && film.date && pDate(film.date) <= t);

// Build each player's roster and total.
// season: {players:[{id,name}], adjust:{filmId:{status,replaces}}, endDate, picksPer, backupsPer}
// picks: [{pickNo, filmId, playerId, role}]  films: Map(id -> film)  idx: grossIndex
export function standings(season, picks, films, idx, t = today()) {
  const adjust = season.adjust || {};
  const rows = season.players.map((pl) => {
    const mine = picks.filter((p) => p.playerId === pl.id).map((p) => {
      const film = films.get(p.filmId) || { id: p.filmId, title: "(film removed from catalog)" };
      const role = p.role || roleForPick(season, p.pickNo);
      const a = adjust[p.filmId] || {};
      const status = a.status || (role === "backup" ? "bench" : "active");
      return { ...p, film, role, status, replaces: a.replaces || null, gross: filmGross(film, idx), released: isReleased(film, t) };
    });
    const act = mine.filter((x) => x.status === "active");
    const total = act.reduce((s, x) => s + (x.gross || 0), 0);
    const end = pDate(season.endDate);
    const ahead = act.filter((x) => !x.released && (!x.film.date || !end || pDate(x.film.date) <= end))
      .sort((a, b) => ((a.film.date || "9") < (b.film.date || "9") ? -1 : 1));
    const best = act.slice().sort((a, b) => (b.gross || 0) - (a.gross || 0))[0];
    return { player: pl, mine, act, total, released: act.filter((x) => x.released).length, ahead, best };
  }).sort((a, b) => b.total - a.total || a.player.name.localeCompare(b.player.name));
  let prev = null, rk = 0; rows.forEach((r, i) => { if (r.total !== prev) { rk = i + 1; prev = r.total; } r.rank = rk; });
  return rows;
}

export function phase(season, t = today()) {
  const dd = pDate(season.draftDate), ed = pDate(season.endDate);
  if (season.draft && season.draft.status === "live") return { k: "live-draft", label: "Draft in progress" };
  if (dd && t < dd && !(season.draft && season.draft.status === "done")) return { k: "pre", label: "Draft day " + fmtDate(season.draftDate, true) };
  if (ed && t > ed) return { k: "final", label: "Final · season ended " + fmtDate(season.endDate, true) };
  const days = ed ? Math.round((ed - t) / 864e5) : 0;
  return { k: "live", label: "In season · " + days + " day" + (days === 1 ? "" : "s") + " left · ends " + fmtDate(season.endDate, true) };
}

// Parse a pasted chart (Box Office Mojo table copied from the browser, or "rank title $gross" lines).
export function parseChart(text) {
  const out = [];
  text.split(/\r?\n/).filter((l) => l.trim()).forEach((l) => {
    let title = null, gross = null;
    if (l.includes("\t")) {
      const c = l.split("\t").map((x) => x.trim()); if (/^\d+$/.test(c[0])) c.shift();
      title = c.find((x) => x && !/^[$\d,.\-]+$/.test(x));
      const gc = c.filter((x) => /^\$[\d,]+$/.test(x)); gross = gc.length ? Math.max(...gc.map((x) => +x.replace(/[$,]/g, ""))) : null;
    } else {
      const m = l.match(/^\s*(\d+)?\s*(.+?)\s+\$?([\d,]{4,})\s*$/); if (m) { title = m[2].trim(); gross = +m[3].replace(/,/g, ""); }
    }
    if (title && gross != null) out.push({ title, gross });
  });
  return out.sort((a, b) => b.gross - a.gross).map((r, i) => ({ rank: i + 1, ...r }));
}
