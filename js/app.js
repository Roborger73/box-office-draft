import * as DB from "./data.js";
import { SITE_NAME, BOX_OFFICE_BASE } from "./config.js";
import {
  norm, pDate, isoDay, today, MONTHS, fmtDate, money, short, ordinal, esc, parseMoney, parseDate, parseMonthDay,
  turnPlayer, isReverse, presetPattern, orderLabel, ORDER_PRESETS, totalPicks, roleForPick, grossIndex, filmGross, isReleased, standings, phase, parseChart,
} from "./score.js";

const DEFAULT_RULES = (picks, backups) =>
  `Each player drafts ${picks} films from the coming year's release calendar, plus ${backups} backup pick${backups === 1 ? "" : "s"}. The draft happens in mid-January, in the round order the commissioner sets.\n\n` +
  `Your score is the combined domestic box office of your active films, counted through January 15 of the following year. Films released late in the year keep earning until that date.\n\n` +
  `A backup pick only counts if it's activated to replace one of your picks, for example when a drafted film leaves the year's release calendar.\n\n` +
  `The player with the highest total on January 15 wins.`;

/* ---------------- state ---------------- */
const S = {
  user: null, admin: false, authReady: false, myLeagues: [], leagueNames: {},
  lid: null, league: null, members: [], seasons: [], invite: null,
  year: null, picks: [], claims: {}, catalog: {}, bo: {}, boHist: {},
  ui: { calFilter: "all", chartFilter: "all", chartN: 50, pool: "", poolAll: false },
  admin_: { year: null, films: null, dirty: false },
  err: null,
};
const subs = { league: [], season: [], catalog: {} };
const unsub = (arr) => { arr.forEach((f) => { try { f(); } catch {} }); arr.length = 0; };
const root = document.getElementById("app");
const pcolor = (season, pid) => "var(--p" + ((season.players.findIndex((p) => p.id === pid) % 8 + 8) % 8 + 1) + ")";
const pname = (season, pid) => (season.players.find((p) => p.id === pid) || { name: "?" }).name;
const isCommish = () => !!(S.user && S.league && (S.league.commissioners || []).includes(S.user.uid));
const isMember = () => !!(S.user && S.members.some((m) => m.id === S.user.uid));
const season = () => S.seasons.find((s) => s.year === S.year) || null;
const filmsMap = (y) => new Map(((S.catalog[y] && S.catalog[y].films) || []).map((f) => [f.id, f]));
const myClaim = () => { if (!S.user) return null; const e = Object.entries(S.claims).find(([, v]) => v.uid === S.user.uid); return e ? e[0] : null; };

function toast(msg) { document.querySelectorAll(".toast").forEach((x) => x.remove()); const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3600); }
async function act(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (e) { console.error(e); toast(e && e.code === "permission-denied" ? "You don't have permission to do that. If it's your pick, check that it's still your turn." : "That didn't save: " + (e.message || e)); }
}

/* ---------------- routing ---------------- */
function route() {
  const h = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (h[0] === "l" && h[1]) return { name: "league", lid: h[1], tab: h[2] || "standings" };
  if (h[0] === "join" && h[1]) return { name: "join", lid: h[1], code: h[2] || "" };
  if (h[0] === "admin") return { name: "admin" };
  return { name: "home" };
}
function go(hash) { if (location.hash !== hash) location.hash = hash; else render(); }

/* ---------------- data loading ---------------- */
function openLeague(lid) {
  if (S.lid === lid) return;
  unsub(subs.league); unsub(subs.season);
  Object.assign(S, { lid, league: null, members: [], seasons: [], invite: null, year: null, picks: [], claims: {} });
  subs.league.push(DB.onDoc(["leagues", lid], (l) => { S.league = l; if (l) S.leagueNames[lid] = l.name; watchInvite(); render(); }, onErr));
  subs.league.push(DB.onCol(["leagues", lid, "members"], (m) => { S.members = m; render(); }, onErr));
  subs.league.push(DB.onCol(["leagues", lid, "seasons"], (ss) => {
    S.seasons = ss.map((s) => ({ ...s, year: Number(s.id) })).sort((a, b) => b.year - a.year);
    let want = S.year;
    if (!want) { try { want = +localStorage.getItem("bod-year-" + lid) || null; } catch {} }
    if (!S.seasons.some((s) => s.year === want)) want = S.seasons[0] ? S.seasons[0].year : null;
    if (want !== S.year) openSeason(want); else render();
  }, onErr));
}
let inviteUnsub = null;
function watchInvite() {
  if (inviteUnsub || !isCommish()) return;
  inviteUnsub = DB.onDoc(["leagues", S.lid, "private", "invite"], (d) => { S.invite = d; render(); }, () => {});
  subs.league.push(() => { inviteUnsub && inviteUnsub(); inviteUnsub = null; });
}
function openSeason(year) {
  unsub(subs.season); S.year = year; S.picks = []; S.claims = {};
  try { if (year) localStorage.setItem("bod-year-" + S.lid, year); } catch {}
  if (!year) { render(); return; }
  subs.season.push(DB.onCol(["leagues", S.lid, "seasons", String(year), "picks"], (p) => { S.picks = p.sort((a, b) => a.pickNo - b.pickNo); render(); }, onErr));
  subs.season.push(DB.onCol(["leagues", S.lid, "seasons", String(year), "claims"], (c) => { S.claims = Object.fromEntries(c.map((x) => [x.id, x])); render(); }, onErr));
  watchCatalog(year); loadBoxOffice(year); render();
}
function watchCatalog(year) {
  if (!year || subs.catalog[year]) return;
  subs.catalog[year] = DB.onDoc(["catalog", String(year)], (c) => { S.catalog[year] = c || { films: [] , missing: true }; render(); }, onErr);
}
async function fetchJson(url) { const r = await fetch(url, { cache: "no-cache" }); if (!r.ok) throw new Error(r.status); return r.json(); }
// Box office files are read straight from the repository, so the daily update shows up
// without waiting for GitHub Pages to rebuild. Falls back to the copy served with the site.
async function boJson(path) {
  if (BOX_OFFICE_BASE) { try { return await fetchJson(BOX_OFFICE_BASE + path); } catch {} }
  return fetchJson(path);
}
async function loadBoxOffice(year) {
  if (S.bo[year]) return;
  S.bo[year] = { rows: [], loading: true };
  try {
    const latest = await boJson(`data/boxoffice/${year}.json`);
    S.bo[year] = latest;
    // A finished season uses the snapshot from its final tally date.
    const s = S.seasons.find((x) => x.year === year);
    if (s && s.endDate && today() > pDate(s.endDate)) {
      try {
        const idx = await boJson(`data/boxoffice/${year}/index.json`);
        const d = idx.dates.filter((x) => x <= s.endDate).pop();
        if (d && d !== latest.fetchedAt.slice(0, 10)) S.bo[year] = { ...(await boJson(`data/boxoffice/${year}/daily/${d}.json`)), frozenAt: d };
      } catch {}
    }
  } catch { S.bo[year] = { rows: [], missing: true }; }
  render();
}
async function loadHistory(year) {
  if (S.boHist[year]) return;
  S.boHist[year] = { loading: true, snaps: [] };
  try {
    const idx = await boJson(`data/boxoffice/${year}/index.json`);
    let dates = idx.dates;
    const s = season(); if (s && s.endDate) dates = dates.filter((d) => d <= s.endDate);
    const step = Math.max(1, Math.ceil(dates.length / 40));
    const pick = dates.filter((_, i) => i % step === 0 || i === dates.length - 1);
    const snaps = await Promise.all(pick.map(async (d) => ({ date: d, rows: (await boJson(`data/boxoffice/${year}/daily/${d}.json`)).rows })));
    S.boHist[year] = { snaps };
  } catch { S.boHist[year] = { snaps: [] }; }
  render();
}
function onErr(e) { console.error(e); S.err = e.message || String(e); render(); }

async function loadMyLeagues() {
  if (!S.user) { S.myLeagues = []; return; }
  const unsubUser = DB.onDoc(["users", S.user.uid], async (u) => {
    S.myLeagues = (u && u.leagues) || [];
    await Promise.all(S.myLeagues.filter((id) => !S.leagueNames[id]).map(async (id) => { try { const l = await DB.getLeague(id); S.leagueNames[id] = l ? l.name : null; } catch {} }));
    render();
  }, () => {});
  return unsubUser;
}

/* ---------------- shell ---------------- */
function header(title, eyebrow, extra = "", tabs = "") {
  const u = S.user;
  return `<header class="marquee"><div class="bulbs" aria-hidden="true"></div><div class="wrap">
    <div class="topbar"><a class="brand" href="#/">${esc(SITE_NAME)}</a>
      <div class="account">${!DB.configured ? "" : u ? `${u.photoURL ? `<img src="${esc(u.photoURL)}" alt="">` : ""}<span>${esc(u.displayName || "Signed in")}</span>${S.admin ? '<a class="btn sm ghost" href="#/admin">Film catalog</a>' : ""}<button class="btn sm ghost" data-act="signout">Sign out</button>` : `<button class="btn sm ghost" data-act="signin">Sign in with Google</button>`}</div></div>
    ${eyebrow ? `<div class="eyebrow">${eyebrow}</div>` : ""}
    <h1>${esc(title)}</h1>${extra}${tabs}</div></header>`;
}
function render() {
  document.title = S.league && route().name === "league" ? S.league.name + " · " + SITE_NAME : SITE_NAME;
  if (!DB.configured) { root.innerHTML = header(SITE_NAME, "Setup needed") + `<main class="wrap"><div class="panel"><h3>Connect Firebase</h3><p class="note" style="margin:0">Paste your Firebase settings into <code>js/config.js</code>. The README walks through it step by step.</p></div></main>`; return; }
  const r = route();
  if (r.name === "home") return renderHome();
  if (r.name === "join") return renderJoin(r);
  if (r.name === "admin") return renderAdmin();
  return renderLeague(r);
}

/* ---------------- home ---------------- */
function renderHome() {
  const signed = !!S.user;
  root.innerHTML = header(SITE_NAME, "Fantasy box office leagues", `<p class="hero-copy">Draft films from the year's release calendar. Whoever's films earn the most at the domestic box office by January 15 wins. Grosses update every morning from Box Office Mojo.</p>`) +
  `<main class="wrap">
    ${signed ? `<section style="display:grid;gap:12px"><h2>Your leagues</h2>
      ${S.myLeagues.length ? `<div class="league-list">${S.myLeagues.map((id) => `<a class="league-card" href="#/l/${esc(id)}"><b>${esc(S.leagueNames[id] || "Loading…")}</b><span class="note">Open standings</span></a>`).join("")}</div>` : `<div class="empty">You're not in a league yet. Start one below, or open an invite link from your commissioner.</div>`}</section>
    <section class="panel"><h3>Start a league</h3>
      <div class="form-row"><label class="field" style="flex:3 1 240px">League name<input id="nl-name" placeholder="Friday Night Box Office League"></label>
      <label class="field" style="flex:0 1 110px">Picks each<input id="nl-picks" type="number" min="1" value="5"></label>
      <label class="field" style="flex:0 1 110px">Backups each<input id="nl-backs" type="number" min="0" value="1"></label>
      <button class="btn primary" data-act="createleague">Create league</button></div>
      <p class="note" style="margin:0">You'll be the commissioner. Next you'll add players and get an invite link to send them.</p></section>`
    : `<section class="panel"><h3>Sign in to see your leagues</h3><p class="note" style="margin:0">Anyone with a league's link can view its standings without signing in. Sign in to start a league, join one, or make picks.</p><div><button class="btn primary" data-act="signin">Sign in with Google</button></div></section>`}
  </main>`;
}

/* ---------------- join ---------------- */
let joinState = {};
async function renderJoin(r) {
  if (joinState.lid !== r.lid) { joinState = { lid: r.lid, league: undefined }; DB.getLeague(r.lid).then((l) => { joinState.league = l; render(); }).catch(() => { joinState.league = null; render(); }); }
  const l = joinState.league;
  const body = l === undefined ? `<div class="empty">Loading the invite…</div>`
    : !l ? `<div class="empty">This invite link doesn't match a league. Ask your commissioner for a fresh one.</div>`
    : !S.user ? `<section class="panel"><h3>Join ${esc(l.name)}</h3><p class="note" style="margin:0">Sign in with Google to join. Your name will show on the league's member list.</p><div><button class="btn primary" data-act="signin">Sign in with Google</button></div></section>`
    : S.myLeagues.includes(r.lid) ? `<section class="panel"><h3>You're in ${esc(l.name)}</h3><div><a class="btn primary" href="#/l/${esc(r.lid)}">Open the league</a></div></section>`
    : `<section class="panel"><h3>Join ${esc(l.name)}</h3><p class="note" style="margin:0">After joining, pick which player is you so you can draft on your turn.</p><div><button class="btn primary" data-act="join" data-lid="${esc(r.lid)}" data-code="${esc(r.code)}">Join league</button></div></section>`;
  root.innerHTML = header(l ? l.name : SITE_NAME, "League invite") + `<main class="wrap">${body}</main>`;
}

/* ---------------- league ---------------- */
const TABS = [["standings", "Standings"], ["teams", "Teams"], ["draft", "Draft room"], ["calendar", "Release calendar"], ["chart", "Year's chart"], ["rules", "Rules & seasons"]];
function renderLeague(r) {
  openLeague(r.lid);
  const L = S.league;
  if (!L) { root.innerHTML = header(SITE_NAME, "") + `<main class="wrap"><div class="empty">${S.err ? "This league couldn't be loaded. Check the link." : "Loading the league…"}</div></main>`; return; }
  const s = season();
  const tabs = TABS.concat(isCommish() ? [["manage", "Commissioner"]] : []);
  const tab = tabs.some(([k]) => k === r.tab) ? r.tab : "standings";
  const ph = s ? phase(s) : null;
  const extra = `<div class="marquee-row">${ph ? `<span class="pill ${ph.k === "final" ? "final" : ""}"><span class="dot"></span>${esc(ph.label)}</span>` : ""}
    ${S.seasons.length > 1 ? `<label class="season-pick">Season <select id="season-sel">${S.seasons.map((x) => `<option value="${x.year}"${x.year === S.year ? " selected" : ""}>${x.year}</option>`).join("")}</select></label>` : ""}</div>`;
  const nav = `<nav class="tabs" aria-label="Sections">${tabs.map(([k, l]) => `<a href="#/l/${esc(S.lid)}/${k}"${k === tab ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;
  const eyebrow = s ? `${ordinal(s.edition || 1)} Annual · ${s.year} season` : "No seasons yet";
  let body;
  if (tab === "manage") body = vManage(s);
  else if (tab === "rules") body = vRules(s);
  else if (!s) body = `<div class="empty">No season has been set up yet.${isCommish() ? ` <a href="#/l/${esc(S.lid)}/manage">Set up the first season</a>.` : " Your commissioner will set one up."}</div>`;
  else body = ({ standings: vStandings, teams: vTeams, draft: vDraft, calendar: vCalendar, chart: vChart }[tab])(s);
  root.innerHTML = header(L.name, eyebrow, extra, nav) + `<main class="wrap">${claimPrompt(s)}${body}</main>`;
}
function claimPrompt(s) {
  if (!s || !S.user) return "";
  if (!isMember()) return "";
  if (myClaim()) return "";
  const open = s.players.filter((p) => !S.claims[p.id]);
  if (!open.length) return "";
  return `<section class="warn-box"><b>Which player are you?</b> Link yourself to your spot so you can draft on your turn.
    <div class="form-row" style="margin-top:8px"><select id="claim-sel" class="search" style="max-width:220px">${open.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select><button class="btn" data-act="claim">That's me</button></div></section>`;
}

function seasonContext(s) {
  const films = filmsMap(s.year);
  const bo = S.bo[s.year] || { rows: [] };
  const idx = grossIndex(bo.rows);
  return { films, idx, bo, rows: standings(s, S.picks, films, idx) };
}
function updatedNote(bo) {
  if (bo.loading) return "loading grosses…";
  if (bo.missing) return "no box office numbers yet";
  if (bo.frozenAt) return "final grosses as of " + fmtDate(bo.frozenAt, true);
  return bo.fetchedAt ? "grosses updated " + fmtDate(isoDay(new Date(bo.fetchedAt)), true) : "";
}

function vStandings(s) {
  const { rows, bo } = seasonContext(s);
  const ph = phase(s);
  if (!S.picks.length) return `<section class="empty"><h2>No picks yet</h2><p class="sub">The ${s.year} draft is set for ${fmtDate(s.draftDate, true)}. Standings appear once picks are in.</p></section>`;
  const max = Math.max(1, ...rows.map((r) => r.total));
  const [a, b] = rows;
  const stillToOpen = rows.reduce((n, r) => n + r.ahead.length, 0);
  const lead = a && b ? `<div class="lead"><div class="big num">${short(a.total - b.total)}</div><div><p class="who">${esc(a.player.name)} ${ph.k === "final" ? "won the " + s.year + " season" : "leads " + esc(b.player.name)}</p><p class="sub">${ph.k === "final" ? "Final margin over second place." : "Margin over second place, with " + stillToOpen + " drafted film" + (stillToOpen === 1 ? "" : "s") + " still to open before " + fmtDate(s.endDate, true) + "."}</p></div></div>` : "";
  const upcoming = rows.flatMap((r) => r.ahead.map((x) => ({ x, pid: r.player.id }))).sort((p, q) => ((p.x.film.date || "9") < (q.x.film.date || "9") ? -1 : 1));
  const unmatched = rows.flatMap((r) => r.act).filter((x) => x.released && x.gross == null);
  return `${lead}
  <section style="display:grid;gap:12px"><div><h2>Standings</h2><p class="sub">Combined domestic box office of each player's active films · ${esc(updatedNote(bo))}</p></div>
  <div class="standings">${rows.map((r) => `<div class="st-row${r.rank === 1 ? " first" : ""}">
    <div class="rank num">${r.rank}</div>
    <div style="min-width:0"><div class="pname"><span class="swatch" style="background:${pcolor(s, r.player.id)}"></span>${esc(r.player.name)}</div>
      <div class="meta">${r.released} of ${r.act.length} released${r.best && r.best.gross ? " · best: " + esc(r.best.film.title) : ""}</div>
      ${r.ahead.length ? `<div class="chips">${r.ahead.map((x) => `<span class="chip up">${esc(x.film.title)} · ${fmtDate(x.film.date)}</span>`).join("")}</div>` : ""}</div>
    <div class="barcell"><div class="bar">${r.act.filter((x) => x.gross).sort((p, q) => q.gross - p.gross).map((x) => `<span title="${esc(x.film.title)}: ${esc(money(x.gross))}" style="width:${(x.gross / max * 100).toFixed(2)}%;background:${pcolor(s, r.player.id)};border-right:2px solid var(--surface)"></span>`).join("")}</div></div>
    <div class="total num">${short(r.total)}<small>${money(r.total)}</small></div></div>`).join("")}</div></section>
  ${overTime(s)}
  ${upcoming.length ? `<section style="display:grid;gap:12px"><div><h2>Still to open</h2><p class="sub">Drafted films that haven't been released yet</p></div>
   <div class="upcoming">${upcoming.map(({ x, pid }) => `<div class="up-card"><div class="up-date">${fmtDate(x.film.date)}</div><div class="up-title">${esc(x.film.title)}</div><div class="drafter" style="font-size:13px"><span class="swatch" style="background:${pcolor(s, pid)}"></span>${esc(pname(s, pid))}</div></div>`).join("")}</div></section>` : ""}
  ${unmatched.length ? `<p class="note">Released but no gross found yet: ${unmatched.map((x) => esc(x.film.title)).join(", ")}. ${S.admin ? 'Link them to Box Office Mojo titles in the <a href="#/admin">film catalog</a>.' : "The site admin can link these to Box Office Mojo titles."}</p>` : ""}
  ${s.notes ? `<p class="note">${esc(s.notes)}</p>` : ""}`;
}
function overTime(s) {
  loadHistory(s.year);
  const h = S.boHist[s.year];
  if (!h || h.loading || h.snaps.length < 2) return "";
  const films = filmsMap(s.year);
  const series = s.players.map((p) => ({ p, pts: [] }));
  h.snaps.forEach((snap) => {
    const rows = standings(s, S.picks, films, grossIndex(snap.rows), pDate(snap.date));
    rows.forEach((r) => series.find((x) => x.p.id === r.player.id).pts.push(r.total));
  });
  const W = 720, H = 260, L = 56, R = 12, T = 12, B = 28;
  const maxY = Math.max(1, ...series.flatMap((x) => x.pts));
  const X = (i) => L + (i / (h.snaps.length - 1)) * (W - L - R);
  const Y = (v) => T + (1 - v / maxY) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  return `<section style="display:grid;gap:12px"><div><h2>The race</h2><p class="sub">Each player's total on every day the numbers were recorded</p></div>
  <div class="over"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Player totals over time">
    ${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" stroke-width="1"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${short(v)}</text>`).join("")}
    <text x="${L}" y="${H - 8}" font-size="11" fill="var(--muted)">${fmtDate(h.snaps[0].date)}</text><text x="${W - R}" y="${H - 8}" font-size="11" fill="var(--muted)" text-anchor="end">${fmtDate(h.snaps[h.snaps.length - 1].date)}</text>
    ${series.map((x) => `<polyline fill="none" stroke="${pcolor(s, x.p.id)}" stroke-width="2.5" stroke-linejoin="round" points="${x.pts.map((v, i) => X(i).toFixed(1) + "," + Y(v).toFixed(1)).join(" ")}"/><circle cx="${X(x.pts.length - 1)}" cy="${Y(x.pts[x.pts.length - 1])}" r="3.5" fill="${pcolor(s, x.p.id)}"/>`).join("")}
  </svg><div class="legend">${series.map((x) => `<span><span class="swatch" style="background:${pcolor(s, x.p.id)}"></span>${esc(x.p.name)}</span>`).join("")}</div></div></section>`;
}

function vTeams(s) {
  const { rows, films } = seasonContext(s);
  const cm = isCommish();
  return `<section style="display:grid;gap:12px"><div><h2>Teams</h2><p class="sub">${s.picksPer || 5} picks and ${s.backupsPer || 0} backup${(s.backupsPer || 0) === 1 ? "" : "s"} per player</p></div>
  ${cm ? addPickPanel(s, films) : ""}
  <div class="teams">${rows.map((r) => {
    const picks = r.mine.filter((x) => x.role !== "backup").sort((a, b) => ((a.film.date || "9") < (b.film.date || "9") ? -1 : 1));
    const backs = r.mine.filter((x) => x.role === "backup");
    const claim = S.claims[r.player.id]; const owner = claim && S.members.find((m) => m.id === claim.uid);
    const line = (x) => {
      const dim = x.status !== "active";
      let tag = "";
      if (x.role === "backup") tag = x.status === "active" ? '<span class="tag on">Backup · active</span>' : '<span class="tag backup">Backup</span>';
      if (x.status === "replaced") tag = '<span class="tag out">Replaced</span>';
      if (x.status === "active" && !x.released) tag += ' <span class="tag up">Upcoming</span>';
      const rep = x.replaces ? films.get(x.replaces) : null;
      const ctrl = cm ? `<span style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap">${statusSelect(x)}${x.role === "backup" && x.status === "active" ? replacesSelect(r, x) : ""}<button class="btn sm danger" data-act="rmpick" data-pn="${x.pickNo}">Remove</button></span>` : "";
      return `<div class="pick${dim ? " dim" : ""}"><div class="ttl">${esc(x.film.title)}</div><div class="g num">${x.gross != null ? short(x.gross) : ""}</div>
      <div class="info"><span>${fmtDate(x.film.date)}</span>${tag}${rep ? `<span>for ${esc(rep.title)}</span>` : ""}${dim && x.gross && x.status === "bench" ? `<span>(would add ${short(x.gross)})</span>` : ""}${ctrl}</div></div>`;
    };
    return `<article class="team" style="--pc:${pcolor(s, r.player.id)}"><div class="team-head"><div><div class="t">${esc(r.player.name)}</div><div class="r">${ordinal(r.rank)} place${owner ? " · " + esc(owner.name || "linked") : ""}</div></div><div class="team-total num">${short(r.total)}</div></div>
      <div>${picks.map(line).join("") || '<p class="note">No picks yet.</p>'}${backs.map(line).join("")}</div></article>`;
  }).join("")}</div></section>`;
}
function statusSelect(x) {
  const opts = x.role === "backup" ? [["bench", "Not used"], ["active", "Activated"]] : [["active", "Counts"], ["replaced", "Replaced"]];
  return `<select data-adj="${esc(x.filmId)}" data-k="status" aria-label="Status for ${esc(x.film.title)}">${opts.map(([v, l]) => `<option value="${v}"${x.status === v ? " selected" : ""}>${l}</option>`).join("")}</select>`;
}
function replacesSelect(r, x) {
  const picks = r.mine.filter((y) => y.role !== "backup");
  return `<select data-adj="${esc(x.filmId)}" data-k="replaces" aria-label="Pick replaced by ${esc(x.film.title)}"><option value="">Replaces…</option>${picks.map((y) => `<option value="${esc(y.filmId)}"${x.replaces === y.filmId ? " selected" : ""}>${esc(y.film.title)}</option>`).join("")}</select>`;
}
function addPickPanel(s, films) {
  const taken = new Set(S.picks.map((p) => p.filmId));
  const avail = [...films.values()].filter((f) => !taken.has(f.id)).sort((a, b) => a.title.localeCompare(b.title));
  return `<details class="panel"><summary style="cursor:pointer;font-weight:600">Add a pick by hand</summary>
   <div class="form-row" style="margin-top:10px"><label class="field" style="flex:1 1 140px">Player<select id="ap-player">${s.players.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>
   <label class="field" style="flex:3 1 220px">Film<select id="ap-film">${avail.map((f) => `<option value="${esc(f.id)}">${esc(f.title)}${f.date ? " (" + fmtDate(f.date) + ")" : ""}</option>`).join("")}</select></label>
   <label class="field" style="flex:1 1 120px">Type<select id="ap-role"><option value="pick">Pick</option><option value="backup">Backup</option></select></label>
   <button class="btn" data-act="addpick">Add pick</button></div></details>`;
}

/* ---------------- draft room ---------------- */
function vDraft(s) {
  const films = filmsMap(s.year);
  const cat = S.catalog[s.year];
  const d = s.draft || { status: "setup", order: s.players.map((p) => p.id), next: 0 };
  const total = totalPicks(s);
  const n = s.players.length;
  const cm = isCommish();
  const byNo = new Map(S.picks.map((p) => [p.pickNo, p]));
  const rounds = (s.picksPer || 5) + (s.backupsPer || 0);
  const order = d.order && d.order.length === n ? d.order : s.players.map((p) => p.id);
  const done = d.status === "done" || (d.status === "live" && d.next >= total);
  const onClock = d.status === "live" && !done ? turnPlayer(order, d.next, d.reverse) : null;
  const pattern = Array.from({ length: rounds }, (_, r) => isReverse(d.reverse, r));
  const presetKey = Object.keys(ORDER_PRESETS).find((k) => presetPattern(k, rounds).every((v, r) => v === pattern[r]));
  const mine = onClock && S.claims[onClock] && S.user && S.claims[onClock].uid === S.user.uid;

  const board = `<div class="board-wrap"><table class="board"><thead><tr><th></th>${order.map((pid) => `<th style="--pc:${pcolor(s, pid)}">${esc(pname(s, pid))}</th>`).join("")}</tr></thead><tbody>
    ${Array.from({ length: rounds }, (_, rd) => `<tr><td class="rd">${rd < (s.picksPer || 5) ? "Round " + (rd + 1) : "Backup"}<div class="fs">${pattern[rd] ? n + "-1" : "1-" + n}</div></td>${order.map((pid) => {
      const posInRound = pattern[rd] ? n - 1 - order.indexOf(pid) : order.indexOf(pid);
      const no = rd * n + posInRound; const p = byNo.get(no); const f = p && films.get(p.filmId);
      return `<td class="${no === d.next && d.status === "live" ? "now" : ""}">${p ? `<div class="ft">${esc(f ? f.title : "?")}</div><div class="fs">#${no + 1}${f && f.date ? " · " + fmtDate(f.date) : ""}</div>` : `<span class="fs">#${no + 1}</span>`}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;

  if (d.status === "setup") {
    return `<section style="display:grid;gap:12px"><div><h2>Draft room</h2><p class="sub">${n} players · ${rounds} rounds · ${total} picks · rounds go ${orderLabel(d.reverse, rounds, n)}</p></div>
    ${!cat || cat.missing || !cat.films.length ? `<div class="warn-box">The ${s.year} film list hasn't been added yet, so there's nothing to draft. ${S.admin ? 'Add it in the <a href="#/admin">film catalog</a>.' : "The site admin adds it."}</div>` : ""}
    ${cm ? `<div class="panel"><h3>Draft order</h3><p class="note" style="margin:0">Players can draft from their own phones once they've linked themselves to a spot; you can always pick for anyone.</p>
      <div class="order-list">${order.map((pid, i) => `<div><span class="n">${i + 1}</span><span class="grow">${esc(pname(s, pid))}</span><span class="note">${S.claims[pid] ? "linked" : "not linked"}</span><button class="btn sm" data-act="ord" data-i="${i}" data-dir="-1" aria-label="Move ${esc(pname(s, pid))} up"${i === 0 ? " disabled" : ""}>↑</button><button class="btn sm" data-act="ord" data-i="${i}" data-dir="1" aria-label="Move ${esc(pname(s, pid))} down"${i === n - 1 ? " disabled" : ""}>↓</button></div>`).join("")}</div>
      <h3 style="margin-top:6px">Round order</h3>
      <div class="form-row"><div class="seg" role="group" aria-label="Round order style">${Object.entries(ORDER_PRESETS).map(([k, v]) => `<button data-act="preset" data-v="${k}" aria-pressed="${presetKey === k}">${v.label}</button>`).join("")}<button aria-pressed="${!presetKey}" disabled>Custom</button></div>
        <span class="note">Snake goes 1-${n}, ${n}-1, 1-${n}… Paired goes 1-${n}, ${n}-1, ${n}-1, 1-${n}, 1-${n}, ${n}-1… Tap a round to flip it.</span></div>
      <div class="form-row">${pattern.map((rev, r) => `<button class="btn sm" data-act="fliprd" data-r="${r}" aria-label="Flip ${r < (s.picksPer || 5) ? "round " + (r + 1) : "backup round"}">${r < (s.picksPer || 5) ? "R" + (r + 1) : "Backup"}: ${rev ? n + "-1" : "1-" + n}</button>`).join("")}</div>
      <div class="form-row"><button class="btn" data-act="shuffle">Shuffle order</button><button class="btn primary" data-act="startdraft"${S.picks.length ? "" : ""}>${d.next > 0 ? "Resume draft" : "Start the draft"}</button></div></div>`
      : `<div class="empty">The draft hasn't started yet. It's scheduled for ${fmtDate(s.draftDate, true)}. Keep this page open on draft night; it updates live.</div>`}
    ${board}</section>`;
  }

  const taken = new Map(S.picks.map((p) => [p.filmId, p]));
  const q = norm(S.ui.pool);
  let pool = [...films.values()].filter((f) => !q || norm(f.title).includes(q) || norm(f.studio).includes(q));
  if (!S.ui.poolAll) pool = pool.filter((f) => !taken.has(f.id));
  pool.sort((a, b) => ((a.date || "9999") < (b.date || "9999") ? -1 : (a.date || "9999") > (b.date || "9999") ? 1 : a.title.localeCompare(b.title)));
  const canPick = !done && (mine || cm);
  const role = onClock ? roleForPick(s, d.next) : null;
  const clock = done ? `<div class="clock"><div><div class="k">Draft complete</div><div class="who">All ${total} picks are in</div><div class="meta">Standings update every morning as the box office comes in.</div></div>${cm && d.status !== "done" ? '<button class="btn" data-act="finishdraft">Close the draft</button>' : ""}</div>`
    : `<div class="clock${mine ? " mine" : ""}"><div><div class="k">${mine ? "You're on the clock" : "On the clock"} · pick ${d.next + 1} of ${total}${role === "backup" ? " · backup round" : ""}</div><div class="who">${esc(pname(s, onClock))}</div>
       <div class="meta">${S.claims[onClock] ? "" : "Not linked to anyone yet, so only the commissioner can pick for this spot. "}${mine ? "Choose a film below." : cm ? "You can pick for them below." : "Waiting for their pick…"}</div></div>
       ${cm ? `<div style="display:grid;gap:6px">${d.next > 0 ? '<button class="btn" data-act="undo">Undo last pick</button>' : ""}<button class="btn" data-act="pausedraft">Pause</button></div>` : ""}</div>`;
  const feed = S.picks.slice().sort((a, b) => b.pickNo - a.pickNo).slice(0, 12);
  return `<section style="display:grid;gap:14px">${clock}
   <div class="two">
    <div style="display:grid;gap:10px;min-width:0"><div class="section-head"><h2>Available films</h2><label class="note" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="pool-all" ${S.ui.poolAll ? "checked" : ""} style="width:auto"> Show taken</label></div>
      <input id="pool-q" class="search" placeholder="Search titles or studios" value="${esc(S.ui.pool)}" aria-label="Search films">
      <div class="tbl-wrap"><div class="pool">${pool.map((f) => { const t = taken.get(f.id); return `<div class="pool-row${t ? " taken" : ""}"><div class="d fs">${fmtDate(f.date)}</div><div style="min-width:0"><div class="ft">${esc(f.title)}</div><div class="fs">${esc([f.studio, f.director].filter(Boolean).join(" · "))}</div></div>
        <div>${t ? `<span class="fs">${esc(pname(s, t.playerId))}</span>` : canPick ? `<button class="btn sm${mine ? " primary" : ""}" data-act="pick" data-film="${esc(f.id)}">${mine ? "Draft" : "Pick for " + esc(pname(s, onClock))}</button>` : ""}</div></div>`; }).join("") || '<div class="pool-row"><span></span><span class="note">No films match.</span></div>'}</div></div></div>
    <div style="display:grid;gap:10px;align-content:start"><h2>Latest picks</h2><div class="panel feed">${feed.map((p) => { const f = films.get(p.filmId); return `<div><span class="fs num">#${p.pickNo + 1}</span><span class="swatch" style="background:${pcolor(s, p.playerId)}"></span><b>${esc(pname(s, p.playerId))}</b><span>${esc(f ? f.title : "?")}</span></div>`; }).join("") || '<p class="note" style="margin:0">No picks yet.</p>'}</div></div>
   </div>
   <h2>Board</h2>${board}</section>`;
}

/* ---------------- calendar & chart ---------------- */
function vCalendar(s) {
  const { films, idx } = seasonContext(s);
  const pickBy = new Map(S.picks.map((p) => [p.filmId, p]));
  const adj = s.adjust || {};
  let list = [...films.values()];
  if (S.ui.calFilter === "drafted") list = list.filter((f) => pickBy.has(f.id));
  if (S.ui.calFilter === "open") list = list.filter((f) => !pickBy.has(f.id));
  const dated = list.filter((f) => f.date).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.title.localeCompare(b.title)));
  const undated = list.filter((f) => !f.date);
  const groups = {}; dated.forEach((f) => { (groups[f.date.slice(0, 7)] = groups[f.date.slice(0, 7)] || []).push(f); });
  const seg = `<div class="seg" role="group" aria-label="Filter films">${[["all", "All films"], ["drafted", "Drafted"], ["open", "Undrafted"]].map(([v, l]) => `<button data-act="calf" data-v="${v}" aria-pressed="${S.ui.calFilter === v}">${l}</button>`).join("")}</div>`;
  const row = (f) => {
    const p = pickBy.get(f.id); const g = filmGross(f, idx);
    const role = p ? p.role || roleForPick(s, p.pickNo) : null; const st = p ? (adj[f.id] && adj[f.id].status) || (role === "backup" ? "bench" : "active") : null;
    const pc = p ? pcolor(s, p.playerId) : "transparent";
    return `<tr class="${p ? "mine" : ""}" style="--pc:${pc}"><td class="d">${f.date ? fmtDate(f.date) : "TBA"}</td>
      <td><div class="ft">${esc(f.title)}</div><div class="fs">${esc([f.studio, f.director].filter(Boolean).join(" · "))}${f.cast ? "<br>" + esc(f.cast) : ""}</div></td>
      <td>${p ? `<span class="drafter"><span class="swatch" style="background:${pc}"></span>${esc(pname(s, p.playerId))}${role === "backup" ? ` <span class="tag ${st === "active" ? "on" : "backup"}">${st === "active" ? "Backup · active" : "Backup"}</span>` : ""}${st === "replaced" ? ' <span class="tag out">Replaced</span>' : ""}</span>` : '<span class="undrafted">Undrafted</span>'}</td>
      <td class="r num">${g != null ? money(g) : isReleased(f) ? "—" : '<span class="undrafted">Not out yet</span>'}</td></tr>`;
  };
  const tbl = (l) => `<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Film</th><th>Drafted by</th><th class="r">Domestic gross</th></tr></thead><tbody>${l.map(row).join("")}</tbody></table></div>`;
  const keys = Object.keys(groups).sort();
  return `<section style="display:grid;gap:12px"><div class="section-head"><div><h2>Release calendar</h2><p class="sub">The ${s.year} draft pool: ${films.size} films, ${S.picks.length} drafted</p></div>${seg}</div>
  ${films.size ? "" : `<div class="empty">The ${s.year} film list hasn't been added yet.${S.admin ? ' Add it in the <a href="#/admin">film catalog</a>.' : ""}</div>`}
  ${keys.map((k) => { const [y, m] = k.split("-"); return `<div class="month"><h3>${MONTHS[+m - 1]} ${y}</h3>${tbl(groups[k])}</div>`; }).join("")}
  ${undated.length ? `<div class="month"><h3>Notable undated</h3>${tbl(undated)}</div>` : ""}</section>`;
}
function vChart(s) {
  const { films, bo } = seasonContext(s);
  const pickByTitle = new Map();
  S.picks.forEach((p) => { const f = films.get(p.filmId); if (f) pickByTitle.set(norm(f.mojoTitle || f.title), { p, f }); });
  let rows = (bo.rows || []).map((r) => ({ ...r, hit: pickByTitle.get(norm(r.title)) }));
  const top = rows[0] ? rows[0].gross : 1;
  const draftedBest = rows.find((r) => r.hit);
  const undraftedBest = rows.find((r) => !r.hit);
  const adj = s.adjust || {};
  const bench = rows.find((r) => r.hit && (r.hit.p.role || roleForPick(s, r.hit.p.pickNo)) === "backup" && !(adj[r.hit.f.id] && adj[r.hit.f.id].status === "active"));
  if (S.ui.chartFilter === "drafted") rows = rows.filter((r) => r.hit);
  if (S.ui.chartFilter === "open") rows = rows.filter((r) => !r.hit);
  rows = rows.slice(0, S.ui.chartN);
  const seg1 = `<div class="seg" role="group" aria-label="Filter chart">${[["all", "All"], ["drafted", "Drafted"], ["open", "Undrafted"]].map(([v, l]) => `<button data-act="chf" data-v="${v}" aria-pressed="${S.ui.chartFilter === v}">${l}</button>`).join("")}</div>`;
  const seg2 = `<div class="seg" role="group" aria-label="Rows shown">${[25, 50, 200].map((n) => `<button data-act="chn" data-v="${n}" aria-pressed="${S.ui.chartN === n}">Top ${n}</button>`).join("")}</div>`;
  return `<section style="display:grid;gap:12px"><div class="section-head"><div><h2>${s.year} domestic chart</h2><p class="sub">From Box Office Mojo, total domestic grosses · ${esc(updatedNote(bo))}</p></div><div class="toolbar">${seg1}${seg2}</div></div>
  ${(bo.rows || []).length ? `<div class="callouts">
    ${draftedBest ? `<div class="callout"><div class="k">Top drafted film</div><div class="v">${esc(draftedBest.title)}</div><div class="note">${short(draftedBest.gross)} for ${esc(pname(s, draftedBest.hit.p.playerId))}</div></div>` : ""}
    ${undraftedBest ? `<div class="callout"><div class="k">Biggest one that got away</div><div class="v">${esc(undraftedBest.title)}</div><div class="note">#${undraftedBest.rank} for the year, ${short(undraftedBest.gross)}, nobody drafted it</div></div>` : ""}
    ${bench ? `<div class="callout"><div class="k">Best unused backup</div><div class="v">${esc(bench.title)}</div><div class="note">${short(bench.gross)} sitting on ${esc(pname(s, bench.hit.p.playerId))}'s bench</div></div>` : ""}</div>
  <div class="tbl-wrap"><table><thead><tr><th class="r">#</th><th>Release</th><th>Drafted by</th><th class="r">Domestic gross</th></tr></thead><tbody>
  ${rows.map((r) => { const pc = r.hit ? pcolor(s, r.hit.p.playerId) : "transparent"; return `<tr class="${r.hit ? "mine" : ""}" style="--pc:${pc}"><td class="r d">${r.rank}</td><td><div class="ft">${esc(r.title)}</div><div class="chart-bar"><span style="width:${(r.gross / top * 100).toFixed(2)}%;${r.hit ? "background:" + pc : ""}"></span></div></td>
  <td>${r.hit ? `<span class="drafter"><span class="swatch" style="background:${pc}"></span>${esc(pname(s, r.hit.p.playerId))}</span>` : '<span class="undrafted">Undrafted</span>'}</td><td class="r num">${money(r.gross)}</td></tr>`; }).join("")}
  </tbody></table></div>` : `<div class="empty">No box office numbers for ${s.year} yet. They appear after the first daily update.</div>`}</section>`;
}

/* ---------------- rules & manage ---------------- */
function vRules(s) {
  const L = S.league;
  return `<section style="display:grid;gap:12px"><div><h2>How it works</h2><p class="sub">${esc(L.name)}</p></div>
  ${s ? `<div class="timeline"><div><span class="note">Draft</span><b>${fmtDate(s.draftDate, true)}</b></div><div><span class="note">Season</span><b>${s.year} releases</b></div><div><span class="note">Final tally</span><b>${fmtDate(s.endDate, true)}</b></div></div>` : ""}
  <div class="prose">${(L.rules || DEFAULT_RULES(L.picksPer || 5, L.backupsPer || 1)).split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join("")}</div></section>
  <section style="display:grid;gap:12px"><h2>Seasons</h2>
  ${S.seasons.length ? `<div class="tbl-wrap"><table><thead><tr><th>Season</th><th>Status</th></tr></thead><tbody>${S.seasons.map((x) => `<tr><td class="ft"><a href="#" data-act="pickyear" data-y="${x.year}">${ordinal(x.edition || 1)} Annual · ${x.year}</a></td><td class="note">${esc(phase(x).label)}</td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">No seasons yet.</div>'}
  </section>
  ${S.user && isMember() && !isCommish() ? `<p><button class="btn sm danger" data-act="leave">Leave this league</button></p>` : ""}`;
}
function vManage(s) {
  if (!isCommish()) return `<div class="empty">Only commissioners can see this page.</div>`;
  const L = S.league;
  const link = S.invite ? `${location.origin}${location.pathname}#/join/${S.lid}/${S.invite.code}` : "";
  const nextYear = S.seasons.length ? S.seasons[0].year + 1 : (new Date().getMonth() >= 1 ? new Date().getFullYear() + 1 : new Date().getFullYear());
  const last = S.seasons[0];
  return `<section style="display:grid;gap:14px"><h2>Commissioner</h2>
  <div class="panel"><h3>Invite link</h3><p class="note" style="margin:0">Send this to your players. Anyone with it can join and link themselves to an open player spot. Anyone with the league's normal address can view standings without joining.</p>
    <div class="copyline"><code id="invite-link">${esc(link || "Loading…")}</code><button class="btn sm" data-act="copyinvite">Copy</button><button class="btn sm" data-act="newinvite">Make a new link</button></div></div>

  ${s ? `<div class="panel"><h3>${s.year} season</h3>
    <div class="form-row"><label class="field" style="flex:1 1 150px">Draft date<input type="date" id="ss-draft" value="${esc(s.draftDate)}"></label>
    <label class="field" style="flex:1 1 150px">Final tally date<input type="date" id="ss-end" value="${esc(s.endDate)}"></label>
    <label class="field" style="flex:0 1 100px">Edition<input type="number" min="1" id="ss-ed" value="${s.edition || 1}"></label>
    <label class="field" style="flex:0 1 100px">Picks each<input type="number" min="1" id="ss-picks" value="${s.picksPer || 5}"></label>
    <label class="field" style="flex:0 1 100px">Backups each<input type="number" min="0" id="ss-backs" value="${s.backupsPer || 0}"></label></div>
    <label class="field">Players, one per line<textarea id="ss-players" style="font-family:var(--body);font-size:14px;min-height:150px">${esc(s.players.map((p) => p.name).join("\n"))}</textarea></label>
    <label class="field">Season note (shown under the standings)<input id="ss-notes" value="${esc(s.notes || "")}"></label>
    <div><button class="btn primary" data-act="saveseason">Save season</button></div>
    <h3 style="margin-top:6px">Who's who</h3><p class="note" style="margin:0">Players usually link themselves after joining. You can also set or clear a link here.</p>
    <div class="tbl-wrap"><table><thead><tr><th>Player</th><th>Linked member</th></tr></thead><tbody>${s.players.map((p) => `<tr><td class="ft">${esc(p.name)}</td><td><select data-claim="${p.id}"><option value="">Not linked</option>${S.members.map((m) => `<option value="${esc(m.id)}"${S.claims[p.id] && S.claims[p.id].uid === m.id ? " selected" : ""}>${esc(m.name || "Member")}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>
    ${s.draft && s.draft.status !== "setup" ? `<div class="form-row"><button class="btn danger" data-act="resetdraft">Reset the draft</button><span class="note">Moves the draft back to setup. Picks already made stay until you remove them.</span></div>` : ""}</div>` : ""}

  <div class="panel"><h3>Start the ${nextYear} season</h3><p class="note" style="margin:0">${last ? `Copies the ${last.year} players. ` : "Add your players after creating it. "}The draft defaults to January 15, ${nextYear} and the final tally to January 15, ${nextYear + 1}.</p>
    <div class="form-row"><label class="field" style="flex:0 1 120px">Year<input type="number" id="ns-year" value="${nextYear}"></label><button class="btn" data-act="newseason">Create season</button></div>
    <p class="note" style="margin:6px 0 0">Or import a past season from a season file on your computer. The file stays private: it's read in your browser and saved only to this league.</p>
    <div class="form-row"><label class="btn" style="position:relative;display:inline-flex;align-items:center;gap:8px">Choose season file<input type="file" id="import-file" accept=".json,application/json" style="position:absolute;width:1px;height:1px;opacity:0"></label></div></div>

  <div class="panel"><h3>League</h3>
    <label class="field">League name<input id="lg-name" value="${esc(L.name)}"></label>
    <label class="field">Rules<textarea id="lg-rules" style="font-family:var(--body);font-size:14px;min-height:200px">${esc(L.rules || DEFAULT_RULES(L.picksPer || 5, L.backupsPer || 1))}</textarea></label>
    <div><button class="btn primary" data-act="saveleague">Save league</button></div></div>

  <div class="panel"><h3>Members</h3><div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Role</th><th></th></tr></thead><tbody>
    ${S.members.map((m) => { const c = (L.commissioners || []).includes(m.id); return `<tr><td class="ft">${esc(m.name || "Member")}</td><td class="note">${c ? "Commissioner" : "Player"}</td><td class="r">${m.id === S.user.uid ? "" : `<button class="btn sm" data-act="${c ? "demote" : "promote"}" data-uid="${esc(m.id)}">${c ? "Remove commissioner" : "Make commissioner"}</button> <button class="btn sm danger" data-act="kick" data-uid="${esc(m.id)}">Remove</button>`}</td></tr>`; }).join("")}
  </tbody></table></div></div></section>`;
}

/* ---------------- admin: film catalog ---------------- */
function renderAdmin() {
  if (!S.authReady) { root.innerHTML = header("Film catalog", "Site admin") + '<main class="wrap"><div class="empty">Loading…</div></main>'; return; }
  if (!S.admin) { root.innerHTML = header("Film catalog", "Site admin") + `<main class="wrap"><div class="empty">Only site admins can edit the film catalog. ${S.user ? "Your account isn't an admin yet; the README explains how to add one." : "Sign in first."}</div></main>`; return; }
  const A = S.admin_;
  if (!A.year) A.year = new Date().getMonth() === 11 ? new Date().getFullYear() + 1 : new Date().getFullYear();
  watchCatalog(A.year); loadBoxOffice(A.year);
  const cat = S.catalog[A.year];
  if (cat && !A.films) A.films = JSON.parse(JSON.stringify(cat.films || []));
  const bo = S.bo[A.year] || { rows: [] };
  const idx = grossIndex(bo.rows);
  const films = (A.films || []).slice().sort((a, b) => ((a.date || "9999") < (b.date || "9999") ? -1 : (a.date || "9999") > (b.date || "9999") ? 1 : a.title.localeCompare(b.title)));
  const usedTitles = new Set(films.map((f) => norm(f.mojoTitle || f.title)));
  const unclaimedRows = (bo.rows || []).filter((r) => !usedTitles.has(norm(r.title)));
  const noGross = films.filter((f) => isReleased(f) && filmGross(f, idx) == null);
  root.innerHTML = header("Film catalog", "Site admin · shared by every league") + `<main class="wrap">
  <div class="cbar" style="border-radius:12px"><div class="wrap" style="padding-left:14px;padding-right:14px"><div class="msg">${A.dirty ? "<b>Unsaved changes.</b> Every league using " + A.year + " sees the catalog once you save." : "Each year's release calendar, shared by every league. Grosses come from Box Office Mojo automatically."}</div>
    <label class="season-pick" style="color:var(--ink)">Year <input type="number" id="ad-year" value="${A.year}" style="width:90px" class="search"></label>
    ${A.dirty ? '<button class="btn" data-act="addiscard">Discard</button>' : ""}<button class="btn primary" data-act="adsave"${A.dirty ? "" : " disabled"}>Save catalog</button></div></div>
  ${!cat ? '<div class="empty">Loading…</div>' : `
  ${(!A.films || !A.films.length) ? `<div class="panel"><h3>No films for ${A.year} yet</h3><p class="note" style="margin:0">Paste the release calendar below, or load the file at <code>data/catalog/${A.year}.json</code> if the repository has one.</p><div><button class="btn" data-act="adloadfile">Load from data/catalog/${A.year}.json</button></div></div>` : ""}
  <section class="panel"><h3>Add films</h3>
    <div class="form-row"><label class="field" style="flex:2 1 200px">Title<input id="nf-title"></label><label class="field" style="flex:1 1 120px">Release date<input id="nf-date" placeholder="3/6" autocomplete="off"></label>
    <label class="field" style="flex:1 1 140px">Studio<input id="nf-studio"></label><label class="field" style="flex:1 1 160px">Director<input id="nf-dir"></label><label class="field" style="flex:2 1 200px">Cast<input id="nf-cast"></label>
    <button class="btn" data-act="addfilm">Add film</button></div>
    <details><summary class="note" style="cursor:pointer">Paste many films from a spreadsheet</summary><div style="display:grid;gap:8px;margin-top:10px">
      <p class="note" style="margin:0">One film per line, columns separated by tabs (copying rows from Excel or Google Sheets does this): Title, Release date, Director, Cast, Studio. Dates can leave off the year, like 3/6; ${A.year} is assumed.</p>
      <label class="field">Rows<textarea id="nf-bulk"></textarea></label><div><button class="btn" data-act="bulkfilms">Add these films</button></div></div></details></section>
  ${noGross.length ? `<section class="panel"><h3>Released films with no gross found</h3><p class="note" style="margin:0">Box Office Mojo may list these under another title. Pick the matching title, or leave it if the film hasn't really opened.</p>
    <div class="tbl-wrap"><table><tbody>${noGross.map((f) => `<tr><td class="ft">${esc(f.title)}</td><td class="d">${fmtDate(f.date)}</td><td><select data-af="${esc(f.id)}" data-k="mojoTitle"><option value="">No match</option>${unclaimedRows.slice(0, 300).map((r) => `<option value="${esc(r.title)}">${esc(r.title)} (${short(r.gross)})</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div></section>` : ""}
  <section style="display:grid;gap:10px"><h2>${A.year} films (${films.length})</h2>
  <div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Title</th><th>Studio</th><th>Box Office Mojo title</th><th class="r">Gross</th><th class="r">Override</th><th></th></tr></thead><tbody>
  ${films.map((f) => `<tr><td><input class="date" value="${f.date ? esc(slashDate(f.date, A.year)) : ""}" placeholder="TBA" autocomplete="off" data-af="${esc(f.id)}" data-k="date" aria-label="Release date for ${esc(f.title)}"></td>
    <td><input value="${esc(f.title)}" data-af="${esc(f.id)}" data-k="title" aria-label="Title" style="min-width:180px"></td>
    <td><input value="${esc(f.studio || "")}" data-af="${esc(f.id)}" data-k="studio" aria-label="Studio" style="min-width:110px"></td>
    <td><input value="${esc(f.mojoTitle || "")}" placeholder="Same as title" data-af="${esc(f.id)}" data-k="mojoTitle" aria-label="Box Office Mojo title" style="min-width:150px"></td>
    <td class="r num">${filmGross({ ...f, grossOverride: null }, idx) != null ? short(filmGross({ ...f, grossOverride: null }, idx)) : "—"}</td>
    <td class="r"><input class="money" value="${f.grossOverride != null ? Math.round(f.grossOverride).toLocaleString("en-US") : ""}" placeholder="—" data-af="${esc(f.id)}" data-k="grossOverride" aria-label="Gross override"></td>
    <td><button class="btn sm danger" data-act="rmfilm" data-id="${esc(f.id)}">Remove</button></td></tr>`).join("")}
  </tbody></table></div><p class="note">Override replaces the Box Office Mojo number for one film; leave it empty to use the daily update.</p></section>`}
  </main>`;
}
// "3/6" for the catalog's own year, "3/6/2027" otherwise.
const slashDate = (iso, year) => { const [y, m, d] = iso.split("-").map(Number); return m + "/" + d + (y !== year ? "/" + y : ""); };
const fid = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------------- events ---------------- */
root.addEventListener("input", (e) => {
  if (e.target.id === "pool-q") { S.ui.pool = e.target.value; const pos = e.target.selectionStart; render(); const el = document.getElementById("pool-q"); if (el) { el.focus(); el.setSelectionRange(pos, pos); } }
});
root.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.id === "season-sel") { openSeason(+el.value); return; }
  if (el.id === "import-file") {
    const file = el.files && el.files[0]; el.value = ""; if (!file) return;
    let seed;
    try { seed = JSON.parse(await file.text()); } catch { toast("That file isn't a season file. Choose the .json file you were sent."); return; }
    const ok = seed && seed.season && Array.isArray(seed.season.players) && Array.isArray(seed.picks) && seed.season.year;
    if (!ok) { toast("That file isn't a season file. Choose the .json file you were sent."); return; }
    if (S.seasons.some((x) => x.year === seed.season.year) && !window.__confirmImport) {
      window.__confirmImport = true; toast("There's already a " + seed.season.year + " season. Choose the file again to replace it."); return;
    }
    window.__confirmImport = false;
    await act(() => DB.importSeason(S.lid, seed, S.user.uid), "Imported the " + seed.season.year + " season.");
    openSeason(seed.season.year); return;
  }
  if (el.id === "pool-all") { S.ui.poolAll = el.checked; render(); return; }
  if (el.id === "ad-year") { const y = +el.value; if (y > 1900) { if (S.admin_.dirty) { toast("Save or discard your changes before switching years."); el.value = S.admin_.year; return; } S.admin_ = { year: y, films: null, dirty: false }; render(); } return; }
  if (el.dataset.claim) { const s = season(); await act(() => DB.setClaim(S.lid, s.year, el.dataset.claim, el.value || null), "Link updated."); return; }
  if (el.dataset.adj) {
    const s = season(); const fidv = el.dataset.adj; const cur = { ...((s.adjust || {})[fidv] || {}) };
    if (el.dataset.k === "status") { cur.status = el.value; if (el.value !== "active") delete cur.replaces; }
    else cur.replaces = el.value || null;
    const adjust = { ...(s.adjust || {}), [fidv]: cur };
    // Keep the replaced pick's status in step with the backup that replaces it.
    Object.keys(adjust).forEach((k) => { if (adjust[k].status === "replaced" && !Object.values(adjust).some((a) => a.replaces === k)) delete adjust[k]; });
    Object.values(adjust).forEach((a) => { if (a.status === "active" && a.replaces) adjust[a.replaces] = { status: "replaced" }; });
    await act(() => DB.updateSeason(S.lid, s.year, { adjust }), "Saved.");
    return;
  }
  if (el.dataset.af) {
    const f = S.admin_.films.find((x) => x.id === el.dataset.af); if (!f) return;
    const k = el.dataset.k;
    if (k === "grossOverride") { const n = parseMoney(el.value); if (Number.isNaN(n)) { toast("Enter a number like 56,193,534 or 56.2M."); return; } if (n == null) delete f.grossOverride; else f.grossOverride = n; }
    else if (k === "date") {
      const dt = parseMonthDay(el.value, S.admin_.year);
      if (dt === undefined) { toast("Couldn't read that date. Type the month and day, like 3/6, or leave it blank for TBA."); el.value = f.date ? slashDate(f.date, S.admin_.year) : ""; el.focus(); return; }
      f.date = dt;
    }
    else if (k === "mojoTitle") { if (el.value) f.mojoTitle = el.value; else delete f.mojoTitle; }
    else f[k] = el.value;
    S.admin_.dirty = true; render();
  }
});
root.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act; const s = season();
  const val = (id) => (document.getElementById(id) || {}).value || "";
  switch (a) {
    case "signin": return act(() => DB.signIn());
    case "signout": return act(() => DB.signOut());
    case "calf": S.ui.calFilter = b.dataset.v; return render();
    case "chf": S.ui.chartFilter = b.dataset.v; return render();
    case "chn": S.ui.chartN = +b.dataset.v; return render();
    case "pickyear": e.preventDefault(); openSeason(+b.dataset.y); return go(`#/l/${S.lid}/standings`);
    case "createleague": {
      const name = val("nl-name").trim(); if (!name) return toast("Give the league a name first.");
      const picksPer = Math.max(1, +val("nl-picks") || 5), backupsPer = Math.max(0, +val("nl-backs") || 0);
      let lid; await act(async () => { lid = await DB.createLeague(S.user, { name, picksPer, backupsPer, rules: DEFAULT_RULES(picksPer, backupsPer) }); });
      if (lid) go(`#/l/${lid}/manage`); return;
    }
    case "join": { let ok = false; await act(async () => { await DB.joinLeague(S.user, b.dataset.lid, b.dataset.code); ok = true; }); if (ok) go(`#/l/${b.dataset.lid}/standings`); return; }
    case "leave": return act(() => DB.leaveLeague(S.user, S.lid), "You left the league.");
    case "claim": return act(() => DB.claimPlayer(S.lid, s.year, val("claim-sel"), S.user.uid), "You're linked. You can draft when it's your turn.");
    case "copyinvite": { const t = document.getElementById("invite-link").textContent; try { await navigator.clipboard.writeText(t); toast("Invite link copied."); } catch { const r = document.createRange(); r.selectNodeContents(document.getElementById("invite-link")); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Link selected. Copy it with your keyboard."); } return; }
    case "newinvite": return act(() => DB.newInviteCode(S.lid), "New link made. The old one no longer works.");
    case "saveleague": return act(() => DB.updateLeague(S.lid, { name: val("lg-name").trim() || S.league.name, rules: val("lg-rules") }), "League saved.");
    case "promote": return act(() => DB.updateLeague(S.lid, { commissioners: [...S.league.commissioners, b.dataset.uid] }), "Commissioner added.");
    case "demote": return act(() => DB.updateLeague(S.lid, { commissioners: S.league.commissioners.filter((x) => x !== b.dataset.uid) }), "Commissioner removed.");
    case "kick": return act(() => DB.removeMember(S.lid, b.dataset.uid), "Member removed.");
    case "newseason": {
      const y = +val("ns-year"); if (!(y > 1900)) return toast("Enter a year like 2027.");
      if (S.seasons.some((x) => x.year === y)) return toast("There's already a " + y + " season.");
      const last = S.seasons[0];
      const players = last ? last.players.map((p) => ({ ...p })) : [];
      const seasonDoc = { year: y, edition: last ? (last.edition || 1) + 1 : 1, draftDate: y + "-01-15", endDate: (y + 1) + "-01-15", players, picksPer: S.league.picksPer || 5, backupsPer: S.league.backupsPer ?? 1, draft: { status: "setup", order: players.map((p) => p.id), next: 0, ...(last && last.draft && last.draft.reverse ? { reverse: last.draft.reverse } : {}) }, adjust: {}, notes: "" };
      await act(() => DB.createSeason(S.lid, seasonDoc), "Created the " + y + " season.");
      openSeason(y); return;
    }
    case "saveseason": {
      const names = val("ss-players").split(/\n/).map((x) => x.trim()).filter(Boolean);
      if (new Set(names.map((x) => x.toLowerCase())).size !== names.length) return toast("Two players share a name. Give each a different one.");
      let maxId = Math.max(0, ...s.players.map((p) => +String(p.id).replace(/\D/g, "") || 0));
      const players = names.map((n) => s.players.find((p) => p.name.toLowerCase() === n.toLowerCase()) ? { ...s.players.find((p) => p.name.toLowerCase() === n.toLowerCase()), name: n } : { id: "p" + ++maxId, name: n });
      const removed = s.players.filter((p) => !players.some((q) => q.id === p.id));
      if (removed.some((p) => S.picks.some((x) => x.playerId === p.id))) return toast("Remove that player's picks on the Teams page before removing them.");
      let order = (s.draft && s.draft.order || []).filter((id) => players.some((p) => p.id === id));
      players.forEach((p) => { if (!order.includes(p.id)) order.push(p.id); });
      const patch = { draftDate: val("ss-draft") || s.draftDate, endDate: val("ss-end") || s.endDate, edition: Math.max(1, +val("ss-ed") || 1), picksPer: Math.max(1, +val("ss-picks") || 5), backupsPer: Math.max(0, +val("ss-backs") || 0), players, notes: val("ss-notes").trim(), "draft.order": order };
      return act(() => DB.updateSeason(S.lid, s.year, patch), "Season saved.");
    }
    case "resetdraft": return act(() => DB.updateSeason(S.lid, s.year, { "draft.status": "setup" }), "Draft moved back to setup.");
    case "ord": {
      const order = (s.draft.order || s.players.map((p) => p.id)).slice(); const i = +b.dataset.i, j = i + +b.dataset.dir;
      [order[i], order[j]] = [order[j], order[i]]; return act(() => DB.updateSeason(S.lid, s.year, { "draft.order": order }));
    }
    case "preset": {
      const rounds = (s.picksPer || 5) + (s.backupsPer || 0);
      return act(() => DB.updateSeason(S.lid, s.year, { "draft.reverse": presetPattern(b.dataset.v, rounds) }), ORDER_PRESETS[b.dataset.v].label + " order set.");
    }
    case "fliprd": {
      const rounds = (s.picksPer || 5) + (s.backupsPer || 0);
      const pat = Array.from({ length: rounds }, (_, r) => isReverse(s.draft && s.draft.reverse, r)); const r = +b.dataset.r; pat[r] = !pat[r];
      return act(() => DB.updateSeason(S.lid, s.year, { "draft.reverse": pat }));
    }
    case "shuffle": {
      const order = s.players.map((p) => p.id); for (let i = order.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
      return act(() => DB.updateSeason(S.lid, s.year, { "draft.order": order }), "Order shuffled.");
    }
    case "startdraft": {
      const cat = S.catalog[s.year]; if (!cat || !cat.films || !cat.films.length) return toast("Add the " + s.year + " film list before starting.");
      if (s.players.length < 2) return toast("Add at least two players first.");
      const next = S.picks.length ? Math.max(...S.picks.map((p) => p.pickNo)) + 1 : 0;
      return act(() => DB.updateSeason(S.lid, s.year, { "draft.status": "live", "draft.next": next, "draft.order": (s.draft && s.draft.order && s.draft.order.length === s.players.length) ? s.draft.order : s.players.map((p) => p.id) }), "The draft is live.");
    }
    case "pausedraft": return act(() => DB.updateSeason(S.lid, s.year, { "draft.status": "setup" }), "Draft paused. Resume it from the draft room.");
    case "finishdraft": return act(() => DB.updateSeason(S.lid, s.year, { "draft.status": "done" }), "Draft closed.");
    case "pick": {
      const d = s.draft; const pid = turnPlayer(d.order, d.next, d.reverse);
      b.disabled = true;
      return act(() => DB.makePick(S.lid, s.year, { pickNo: d.next, filmId: b.dataset.film, playerId: pid, role: roleForPick(s, d.next) }, S.user.uid));
    }
    case "undo": {
      const last = S.picks.find((p) => p.pickNo === s.draft.next - 1); if (!last) return;
      return act(() => DB.removePick(S.lid, s.year, last, last.pickNo), "Last pick undone.");
    }
    case "rmpick": { const p = S.picks.find((x) => x.pickNo === +b.dataset.pn); if (!p) return; return act(() => DB.removePick(S.lid, s.year, p, null), "Pick removed."); }
    case "addpick": {
      const filmId = val("ap-film"); if (!filmId) return toast("Choose a film.");
      const pickNo = S.picks.length ? Math.max(...S.picks.map((p) => p.pickNo)) + 1 : 0;
      return act(() => DB.addManualPick(S.lid, s.year, pickNo, filmId, val("ap-player"), val("ap-role"), S.user.uid), "Pick added.");
    }
    // admin
    case "adloadfile": try { const f = await fetchJson(`data/catalog/${S.admin_.year}.json`); S.admin_.films = f.films; S.admin_.dirty = true; render(); toast("Loaded " + f.films.length + " films. Save to publish them."); } catch { toast("There's no data/catalog/" + S.admin_.year + ".json in the repository."); } return;
    case "addiscard": S.admin_.films = null; S.admin_.dirty = false; return render();
    case "adsave": return act(async () => { await DB.saveCatalog(S.admin_.year, S.admin_.films); S.admin_.dirty = false; S.admin_.films = null; }, "Catalog saved.");
    case "rmfilm": {
      const inUse = S.seasons.length && S.picks.some((p) => p.filmId === b.dataset.id);
      S.admin_.films = S.admin_.films.filter((x) => x.id !== b.dataset.id); S.admin_.dirty = true; render();
      return toast(inUse ? "Removed. A league has this film drafted; its pick will show as removed." : "Removed. Save to publish.");
    }
    case "addfilm": {
      const t = val("nf-title").trim(); if (!t) return toast("Give the film a title first.");
      S.admin_.films = S.admin_.films || []; const nd = parseMonthDay(val("nf-date"), S.admin_.year);
      if (nd === undefined) return toast("Couldn't read that date. Type the month and day, like 3/6, or leave it blank for TBA.");
      S.admin_.films.push({ id: fid(), title: t, date: nd, studio: val("nf-studio").trim(), director: val("nf-dir").trim(), cast: val("nf-cast").trim() });
      S.admin_.dirty = true; render(); return toast("Added " + t + ". Save to publish.");
    }
    case "bulkfilms": {
      const lines = val("nf-bulk").split(/\r?\n/).filter((l) => l.trim()); let n = 0, bad = 0;
      S.admin_.films = S.admin_.films || [];
      lines.forEach((l) => { const c = l.split("\t").map((x) => x.trim()); if (!c[0]) return; const d = parseMonthDay(c[1] || "", S.admin_.year); if (d === undefined) bad++; S.admin_.films.push({ id: fid(), title: c[0], date: d || null, director: c[2] || "", cast: c[3] || "", studio: c[4] || "" }); n++; });
      S.admin_.dirty = true; render(); return toast("Added " + n + " film" + (n === 1 ? "" : "s") + (bad ? ". " + bad + " had no readable date and were added as TBA." : ". Save to publish."));
    }
  }
});

/* ---------------- boot ---------------- */
let userUnsub = null;
window.addEventListener("hashchange", () => { render(); window.scrollTo(0, 0); });
DB.watchAuth(async (u) => {
  S.user = u; S.authReady = true; S.admin = false;
  if (userUnsub) { userUnsub(); userUnsub = null; }
  if (u) { DB.touchUser(u).catch(() => {}); S.admin = await DB.isAdmin(u.uid); userUnsub = await loadMyLeagues(); watchInvite(); }
  else S.myLeagues = [];
  render();
});
render();
