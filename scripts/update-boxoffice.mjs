// Daily Box Office Mojo update, run by .github/workflows/boxoffice.yml.
// Reads the same table the league sheet pulled with
//   =IMPORTHTML("https://www.boxofficemojo.com/year/2026/?grossesOption=totalGrosses","table",1)
// and writes:
//   data/boxoffice/<year>.json                 latest chart for the year
//   data/boxoffice/<year>/daily/<date>.json    a snapshot for each day (powers the "over time" chart)
//   data/boxoffice/<year>/index.json           list of snapshot dates, and whether the year is frozen
//
// A season's final tally is January 15 of the following year. After that date the year is
// frozen and never fetched again, so late earnings don't change a finished season.
//
// If the page can't be read (layout change, blocked request), the script exits with an error
// and writes nothing. GitHub emails the repository owner when a scheduled run fails.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const FINAL_MONTH_DAY = "01-15"; // final tally: Jan 15 of the following year
const MIN_ROWS = 10;

export function parseMojoTable(html) {
  const tableMatch = html.match(/<table[\s\S]*?<\/table>/i);
  if (!tableMatch) throw new Error("No <table> found on the page.");
  const rows = [...tableMatch[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((m) =>
    [...m[0].matchAll(/<(t[hd])[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) => clean(c[2]))
  );
  const header = rows.find((r) => r.some((c) => /release/i.test(c)));
  if (!header) throw new Error("Couldn't find the table's header row.");
  const col = (re) => header.findIndex((h) => re.test(h));
  const iRank = col(/^rank$/i);
  const iTitle = col(/^release$/i);
  // Prefer "Total Gross" (lifetime gross of each release) and fall back to "Gross".
  let iGross = col(/^total gross$/i);
  if (iGross < 0) iGross = col(/^gross$/i);
  const iDate = col(/release date/i);
  const iDist = col(/distributor/i);
  if (iTitle < 0 || iGross < 0) throw new Error("Table is missing a Release or Gross column: " + header.join(" | "));
  const out = [];
  for (const r of rows) {
    if (r === header || r.length < header.length - 1) continue;
    const gross = money(r[iGross]);
    const title = r[iTitle];
    if (!title || gross == null) continue;
    out.push({
      rank: iRank >= 0 ? parseInt(r[iRank], 10) || out.length + 1 : out.length + 1,
      title,
      gross,
      ...(iDate >= 0 && r[iDate] ? { released: r[iDate] } : {}),
      ...(iDist >= 0 && r[iDist] && r[iDist] !== "-" ? { distributor: r[iDist] } : {}),
    });
  }
  return out;
}

function clean(s) {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/\s+/g, " ").trim();
}
function money(s) {
  const m = String(s || "").match(/\$([\d,]+)/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

// Years to fetch today: the current year, plus last year until its final tally date.
export function yearsToFetch(now = new Date()) {
  const y = now.getUTCFullYear();
  const md = now.toISOString().slice(5, 10);
  return md <= FINAL_MONTH_DAY ? [y - 1, y] : [y];
}

async function readJson(p, fallback) {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return fallback; }
}

async function updateYear(year, today) {
  const dir = path.join(ROOT, "data", "boxoffice", String(year));
  const indexPath = path.join(dir, "index.json");
  const index = await readJson(indexPath, { year, dates: [], frozen: false });
  if (index.frozen) { console.log(`${year}: frozen, skipping.`); return; }

  const url = `https://www.boxofficemojo.com/year/${year}/?grossesOption=totalGrosses`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; box-office-draft league updater; once daily)",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (!res.ok) throw new Error(`${year}: Box Office Mojo answered ${res.status}.`);
  const rows = parseMojoTable(await res.text());
  if (rows.length < MIN_ROWS) throw new Error(`${year}: only ${rows.length} rows read; the page layout may have changed.`);

  const snapshot = { year, fetchedAt: new Date().toISOString(), source: url, rows };
  await mkdir(path.join(dir, "daily"), { recursive: true });
  await writeFile(path.join(ROOT, "data", "boxoffice", `${year}.json`), JSON.stringify(snapshot));
  await writeFile(path.join(dir, "daily", `${today}.json`), JSON.stringify(snapshot));
  if (!index.dates.includes(today)) index.dates.push(today);
  index.dates.sort();
  // Freeze once the final tally date has been captured.
  const finalDate = `${year + 1}-${FINAL_MONTH_DAY}`;
  if (today >= finalDate) { index.frozen = true; index.finalDate = today; }
  await writeFile(indexPath, JSON.stringify(index));
  console.log(`${year}: ${rows.length} rows, top: ${rows[0].title} $${rows[0].gross.toLocaleString("en-US")}${index.frozen ? " (now frozen)" : ""}`);
}

async function main() {
  // Dates follow US Eastern time, like the league.
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const years = process.argv.slice(2).map(Number).filter(Boolean);
  for (const y of years.length ? years : yearsToFetch(new Date(today + "T12:00:00Z"))) {
    await updateYear(y, today);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => { console.error("Box office update failed:", e.message); process.exit(1); });
}
