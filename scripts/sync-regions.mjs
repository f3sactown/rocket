#!/usr/bin/env node
/**
 * Nightly region sync (run by .github/workflows/sync-regions.yml).
 *
 * For each region in Supabase, reads its Google Sheet through Google's Visualization API and saves
 * a compact copy: active AOs with addresses, roster names, each AO's regulars over the last few
 * months, and every PAX's total posts and Qs. The app reads that copy instead of the sheet.
 *
 * Then it looks up where each AO is for its weather, once per address: its street address (from
 * the tab's Address column when it has one) with the US Census geocoder, else its place's name in
 * its city (the tab's City column) with OpenStreetMap's Nominatim, else the city itself; kept in
 * place_coordinates. One that can't be found is tried again after 30 days.
 *
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The sheets must be shared so anyone with the
 * link can view them, or, with GOOGLE_SHEETS_CLIENT_ID, GOOGLE_SHEETS_CLIENT_SECRET and
 * GOOGLE_SHEETS_REFRESH_TOKEN set, with the Google account they belong to. SHEETS_BASE overrides
 * the Google address (for tests).
 */

const REGULARS_MONTHS = 3;

/**
 * A name in the PAX column left out rather than synced as a PAX: a placeholder such as "Site Closed
 * (Archived)" marking when an AO stopped meeting, or a PAX marked retired, e.g. "007 (Retired)"
 * or a sheet's "last updated" note, e.g. "UPDATED 1/8/2025" (the same rule as isPlaceholderPax in
 * @rocket/core).
 */
function isPlaceholderPax(name) {
  return (
    /\bsite\s*closed\b/i.test(name) ||
    /\(\s*retired\s*\)/i.test(name) ||
    /^\s*updated\b.*\d/i.test(name)
  );
}

/**
 * Tomorrow (YYYY-MM-DD): no post is later than that, so a row dated after it is a sheet's note kept
 * at the top (e.g. dated 1/1/2099), not a post.
 */
function lastPostDate() {
  const day = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return day.toISOString().slice(0, 10);
}
const SHEETS_BASE = process.env.SHEETS_BASE || "https://docs.google.com";
const SUPABASE_URL = process.env.SUPABASE_URL
  ? new URL(process.env.SUPABASE_URL.trim()).origin
  : "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error(
    "::error::Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to run the region sync.",
  );
  process.exit(1);
}

async function supabase(path, body, method, headers = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      `Supabase ${path}: ${response.status} ${await response.text()}`,
    );
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

// Optional: a Google account that can view private sheets (one shared with it rather than with
// anyone who has the link). An OAuth client of a Google Cloud project with the Sheets API on, and a
// refresh token for that account with the read-only Sheets scope (see "Private sheets" in the README).
const GOOGLE = {
  clientId: process.env.GOOGLE_SHEETS_CLIENT_ID?.trim(),
  clientSecret: process.env.GOOGLE_SHEETS_CLIENT_SECRET?.trim(),
  refreshToken: process.env.GOOGLE_SHEETS_REFRESH_TOKEN?.trim(),
};
const canSignIn = !!(
  GOOGLE.clientId &&
  GOOGLE.clientSecret &&
  GOOGLE.refreshToken
);
let accessToken = null;

/** An access token for the Google account, fetched once per run. */
function googleToken() {
  accessToken ??= fetch(
    process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: GOOGLE.clientId,
        client_secret: GOOGLE.clientSecret,
        refresh_token: GOOGLE.refreshToken,
        grant_type: "refresh_token",
      }),
    },
  ).then(async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.access_token)
      throw new Error(
        `Couldn't sign in to Google to read private sheets (${body.error_description || body.error || response.status}). The refresh token may need making again.`,
      );
    return body.access_token;
  });
  return accessToken;
}

/** Sheets that only open signed in, so later queries skip trying them publicly. */
const privateSheets = new Set();
const SHEETS_API = process.env.SHEETS_API || "https://sheets.googleapis.com";

/** One Visualization API request (public sheets); its result, or null if it can't be read. */
async function gviz(sheetId, params) {
  const response = await fetch(
    `${SHEETS_BASE}/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?${params}`,
  );
  const text = await response.text();
  // A sheet that can't be read answers with Google's sign-in page instead.
  const marker = "setResponse(";
  const start = text.indexOf(marker);
  const end = text.lastIndexOf(")");
  if (!response.ok || start < 0 || end < start) return null;
  const result = JSON.parse(text.slice(start + marker.length, end));
  if (result.status === "error") {
    const error = result.errors?.[0];
    throw new Error(
      error?.detailed_message || error?.message || "Sheet query failed",
    );
  }
  return {
    cols: result.table.cols,
    rows: result.table.rows.map((row) =>
      row.c.map((cell) =>
        cell?.v === null || cell?.v === undefined ? "" : cell.v,
      ),
    ),
  };
}

/** A column's letters (A, B … Z, AA …) for its position from 0. */
function columnLetter(index) {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

const tabs = new Map();

/**
 * A whole tab of a private sheet, read signed in with the Sheets API (Google's Visualization API
 * won't take the sign-in): its header row as columns, then its rows, as shown in the sheet.
 */
function privateTab(sheetId, tab) {
  const key = `${sheetId}\u0000${tab}`;
  if (!tabs.has(key))
    tabs.set(
      key,
      (async () => {
        const range = encodeURIComponent(`'${tab.replace(/'/g, "''")}'`);
        const response = await fetch(
          `${SHEETS_API}/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${range}?majorDimension=ROWS`,
          { headers: { Authorization: `Bearer ${await googleToken()}` } },
        );
        const body = await response.json().catch(() => ({}));
        if (!response.ok)
          throw new Error(
            `Couldn't read the "${tab}" tab as the Google account (${body.error?.message || response.status}). Share the sheet so anyone with the link can view it, or with the Google account Rocket reads private sheets as.`,
          );
        const [header = [], ...rows] = body.values ?? [];
        const width = Math.max(header.length, ...rows.map((r) => r.length));
        return {
          cols: Array.from({ length: width }, (_, i) => ({
            id: columnLetter(i),
            label: String(header[i] ?? ""),
          })),
          rows: rows.map((row) =>
            Array.from({ length: width }, (_, i) => row[i] ?? ""),
          ),
        };
      })(),
    );
  const promise = tabs.get(key);
  promise.catch(() => tabs.delete(key));
  return promise;
}

/** A cell as YYYY-MM-DD if it's a date as the sheet shows it (e.g. 12/1/2026), else null. */
function cellDate(value) {
  const shown = String(value ?? "").trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(shown);
  if (match)
    return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(shown);
  if (match) {
    const year = match[3].length === 2 ? `20${match[3]}` : match[3];
    return `${year}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  }
  const parsed = /[a-z]/i.test(shown) ? new Date(shown) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
}

/**
 * Runs the few Visualization API queries the sync makes on a tab read whole: `select` of columns
 * and count/sum/max of them, `where` dates are compared (joined by `and`), `group by`, `limit`.
 * The result is shaped like the Visualization API's, dates as "Date(2026,9,31)".
 */
export function runQuery(table, tq) {
  const match =
    /^select (.+?)(?: where (.+?))?(?: group by (.+?))?(?: limit (\d+))?$/i.exec(
      tq.trim(),
    );
  if (!match)
    throw new Error(`Can't run the query "${tq}" on a private sheet.`);
  const index = (id) => {
    const i = table.cols.findIndex((c) => c.id === id);
    if (i < 0) throw new Error(`No column ${id} in the query "${tq}".`);
    return i;
  };
  const items =
    match[1].trim() === "*"
      ? table.cols.map((c) => ({ column: index(c.id) }))
      : match[1].split(",").map((item) => {
          const fn = /^(count|sum|max)\((\w+)\)$/i.exec(item.trim());
          return fn
            ? { fn: fn[1].toLowerCase(), column: index(fn[2]) }
            : { column: index(item.trim()) };
        });
  const filters = (match[2] ? match[2].split(/ and /i) : []).map((part) => {
    const f = /^(\w+) (>=|<=|>|<|=) date '(\d{4}-\d{2}-\d{2})'$/.exec(
      part.trim(),
    );
    if (!f) throw new Error(`Can't run the query "${tq}" on a private sheet.`);
    return { column: index(f[1]), op: f[2], date: f[3] };
  });
  const passes = (row) =>
    filters.every(({ column, op, date }) => {
      const value = cellDate(row[column]);
      if (!value) return false;
      if (op === ">=") return value >= date;
      if (op === "<=") return value <= date;
      if (op === ">") return value > date;
      if (op === "<") return value < date;
      return value === date;
    });
  let rows = table.rows.filter(passes);
  const cols = items.map(({ column }) => table.cols[column]);
  const limit = match[4] === undefined ? Infinity : Number(match[4]);
  const empty = (value) => String(value ?? "").trim() === "";

  if (!items.some((item) => item.fn)) {
    // A blank row isn't a row.
    rows = rows.filter((row) =>
      items.some(({ column }) => !empty(row[column])),
    );
    return {
      cols,
      rows: rows
        .slice(0, limit)
        .map((row) => items.map(({ column }) => row[column])),
    };
  }

  const groupBy = match[3]
    ? match[3].split(",").map((id) => index(id.trim()))
    : [];
  const groups = new Map();
  for (const row of rows) {
    if (groupBy.length && groupBy.every((column) => empty(row[column])))
      continue;
    const key = JSON.stringify(groupBy.map((column) => row[column]));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  if (!groupBy.length && !groups.size) groups.set("[]", []);
  const aggregate = ({ fn, column }, group) => {
    const values = group.map((row) => row[column]).filter((v) => !empty(v));
    if (fn === "count") return values.length;
    if (fn === "sum")
      return values.reduce(
        (total, v) => total + (Number(String(v).replace(/,/g, "")) || 0),
        0,
      );
    const dates = values.map(cellDate);
    if (dates.length && dates.every(Boolean)) {
      const [y, m, d] = dates.sort().at(-1).split("-").map(Number);
      return `Date(${y},${m - 1},${d})`;
    }
    const numbers = values.map(Number).filter((n) => !Number.isNaN(n));
    return numbers.length ? Math.max(...numbers) : "";
  };
  return {
    cols,
    rows: [...groups.values()]
      .slice(0, limit)
      .map((group) =>
        items.map((item) =>
          item.fn ? aggregate(item, group) : group[0][item.column],
        ),
      ),
  };
}

/** Runs a Visualization API query against one tab and returns { cols, rows } of plain values. */
async function query(sheetId, tab, tq) {
  const params = new URLSearchParams({
    tqx: "out:json",
    headers: "1",
    sheet: tab,
    tq,
  });
  // Public sheets read without signing in; a private one is read as the Google account, if set.
  const result = privateSheets.has(sheetId)
    ? null
    : await gviz(sheetId, params);
  if (result) return result;
  if (!canSignIn)
    throw new Error(
      `Couldn't read the "${tab}" tab. Make sure the sheet is shared so anyone with the link can view it.`,
    );
  const table = await privateTab(sheetId, tab);
  privateSheets.add(sheetId);
  return runQuery(table, tq);
}

const text = (value) => String(value ?? "").trim();

/** A sheet date as YYYY-MM-DD: the API sends dates as "Date(2026,9,31)", with months from 0. */
function sheetDate(value) {
  const match = /^Date\((\d+),(\d+),(\d+)/.exec(text(value));
  if (match)
    return `${match[1]}-${String(Number(match[2]) + 1).padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(text(value))
    ? text(value).slice(0, 10)
    : null;
}
const quote = (s) => (s.includes('"') ? `'${s}'` : `"${s}"`);

/** Column letters for header names in a tab; throws naming any that are missing. */
async function columns(sheetId, tab, names) {
  const { cols } = await query(sheetId, tab, "select * limit 0");
  const byLabel = new Map(
    cols.map((c) => [c.label.trim().toLowerCase(), c.id]),
  );
  const result = {};
  const missing = [];
  for (const [key, name] of Object.entries(names)) {
    if (!name?.trim()) continue;
    const id = byLabel.get(name.trim().toLowerCase());
    if (id) result[key] = id;
    else missing.push(`"${name}"`);
  }
  if (missing.length)
    throw new Error(`Couldn't find ${missing.join(", ")} in the "${tab}" tab.`);
  return result;
}

/** Whether a tab has a column with this header. */
async function hasColumn(sheetId, tab, name) {
  const { cols } = await query(sheetId, tab, "select * limit 0");
  return cols.some((c) => c.label.trim().toLowerCase() === name.toLowerCase());
}

function unique(items, key) {
  const seen = new Map();
  for (const item of items) if (!seen.has(key(item))) seen.set(key(item), item);
  return [...seen.values()];
}

/** A region's attendance tabs: its main one, then any more (each with its own column names). */
function attendanceTabs(config) {
  return [config.attendance, ...(config.moreAttendance ?? [])].filter((a) =>
    a?.sheet?.trim(),
  );
}

async function readRegion({ sheet_id: id, config }) {
  // AOs (sites), leaving out retired ones.
  const { sheet: sitesTab, ...siteNames } = config.sites;
  // The AO's city, when the tab has a City column: it's what places a park's name on the map.
  const cityColumn = config.sites.city ?? "City";
  if (!("city" in config.sites) && !(await hasColumn(id, sitesTab, cityColumn)))
    delete siteNames.city;
  else siteNames.city = cityColumn;
  const siteCols = await columns(id, sitesTab, siteNames);
  const siteKeys = Object.keys(siteCols);
  const siteRows = (
    await query(
      id,
      sitesTab,
      `select ${siteKeys.map((k) => siteCols[k]).join(", ")}`,
    )
  ).rows.map((row) =>
    Object.fromEntries(siteKeys.map((k, i) => [k, text(row[i])])),
  );
  const sites = unique(
    siteRows
      .filter((s) => s.ao && !/^(y|yes|true|x)$/i.test(s.retired ?? ""))
      .map((s) => ({
        name: s.ao,
        address: s.location || s.address,
        day: s.day ?? "",
        time: s.time ?? "",
      })),
    (s) => s.name.toLowerCase(),
  );
  // What finds each AO on the map, by the address it's shown with (not saved with the AO): its
  // street address when the tab has one besides the place's name, and its city.
  const places = new Map(
    siteRows
      .filter((s) => s.location || s.address)
      .map((s) => [
        (s.location || s.address).trim(),
        {
          street: s.location && s.address ? s.address.trim() : "",
          city: s.city?.trim() ?? "",
        },
      ]),
  );

  // Roster names, leaving out placeholders such as "Site Closed (Archived)".
  const rosterCols = await columns(id, config.roster.sheet, {
    name: config.roster.name,
  });
  const roster = unique(
    (await query(id, config.roster.sheet, `select ${rosterCols.name}`)).rows
      .map((row) => ({ name: text(row[0]) }))
      .filter((r) => r.name && !isPlaceholderPax(r.name)),
    (r) => r.name.toLowerCase(),
  );

  // Attendance: regulars per AO recently, and all-time totals per PAX (summed by Google), added up
  // over the region's attendance tab and any more it has (e.g. one for earlier years).
  const since = new Date();
  since.setMonth(since.getMonth() - REGULARS_MONTHS);
  const regularsBy = new Map();
  const statsBy = new Map();
  let latestPostOn = null;
  for (const a of attendanceTabs(config)) {
    const att = await columns(id, a.sheet, {
      date: a.date,
      ao: a.ao,
      pax: a.pax,
      post: a.post,
      q: a.q,
    });
    for (const row of (
      await query(
        id,
        a.sheet,
        `select ${att.ao}, ${att.pax}, count(${att.pax}) where ${att.date} >= date '${since.toISOString().slice(0, 10)}' and ${att.date} <= date '${lastPostDate()}' group by ${att.ao}, ${att.pax}`,
      )
    ).rows) {
      const ao = text(row[0]);
      const pax = text(row[1]);
      if (!ao || !pax || isPlaceholderPax(pax)) continue;
      const key = `${ao}\u0000${pax}`;
      const r = regularsBy.get(key) ?? { ao, pax, posts: 0 };
      r.posts += Number(row[2]) || 0;
      regularsBy.set(key, r);
    }
    for (const row of (
      await query(
        id,
        a.sheet,
        `select ${att.pax}, sum(${att.post}), sum(${att.q}) group by ${att.pax}`,
      )
    ).rows) {
      const pax = text(row[0]);
      if (!pax || isPlaceholderPax(pax)) continue;
      const s = statsBy.get(pax) ?? { pax, posts: 0, qs: 0 };
      s.posts += Math.round(Number(row[1]) || 0);
      s.qs += Math.round(Number(row[2]) || 0);
      statsBy.set(pax, s);
    }
    // The newest post date, to show how current the sheet is (a note dated in the future isn't one).
    const latest = sheetDate(
      (
        await query(
          id,
          a.sheet,
          `select max(${att.date}) where ${att.date} <= date '${lastPostDate()}'`,
        )
      ).rows[0]?.[0],
    );
    if (latest && (!latestPostOn || latest > latestPostOn))
      latestPostOn = latest;
  }
  const regulars = [...regularsBy.values()];
  const stats = [...statsBy.values()];

  return {
    places,
    sites,
    roster,
    regulars,
    stats,
    latestPostOn,
  };
}

/**
 * The region's own exercises and routines, from an optional "Exicon" tab with Name, Category,
 * Tags, Description and Author columns. The author goes at the end of the description in
 * parentheses. Returns null when the region has no such tab (or it lacks Name and Description).
 */
export async function readRegionExicon({ id: regionId, sheet_id: id, config }) {
  const tab = config.exicon?.sheet || "Exicon";
  let cols;
  try {
    cols = await columns(id, tab, { name: "Name", description: "Description" });
  } catch {
    return null;
  }
  const optional = {};
  for (const [key, name] of Object.entries({
    category: "Category",
    tags: "Tags",
    author: "Author",
  })) {
    try {
      Object.assign(optional, await columns(id, tab, { [key]: name }));
    } catch {
      // That column is optional.
    }
  }
  const all = { ...cols, ...optional };
  const keys = Object.keys(all);
  const rows = (
    await query(id, tab, `select ${keys.map((k) => all[k]).join(", ")}`)
  ).rows.map((row) =>
    Object.fromEntries(keys.map((k, i) => [k, text(row[i])])),
  );
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const entries = [];
  for (const row of rows) {
    if (!row.name) continue;
    const category = row.category ?? "";
    const isRoutine = /routine/i.test(category);
    const tags = [
      ...(row.tags ?? "").split(/[,;]/),
      // The category is a tag too, unless it only says exercise or routine.
      /^(exercises?|routines?)$/i.test(category) ? "" : category,
    ]
      .map((t) => t.trim())
      .filter(Boolean);
    const description = [row.description, row.author && `(${row.author})`]
      .filter(Boolean)
      .join(" ");
    entries.push({
      id: `region-${regionId}-${entries.length}`,
      name: row.name,
      description,
      tags: [...new Set(tags)],
      is_routine: isRoutine,
      url,
    });
  }
  return entries;
}

/** An address as place_coordinates keys it (the same as placeKey in _shared/weather.ts). */
const placeKey = (address) => address.trim().replace(/\s+/g, " ").toLowerCase();

/** The street address after a place's name, if it has one (as streetAddress in _shared/weather.ts). */
function streetAddress(address) {
  const parts = address.split(/\s+[-–—]\s+/).map((p) => p.trim());
  const street = [...parts].reverse().find((p) => /\d/.test(p) && /,/.test(p));
  return (street ?? address).trim();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Where an address is, from the US Census geocoder (street addresses), or null. */
async function censusLookup(address) {
  const params = new URLSearchParams({
    address,
    benchmark: "Public_AR_Current",
    format: "json",
  });
  const response = await fetch(
    `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${params}`,
  );
  if (!response.ok) return null;
  const match = (await response.json())?.result?.addressMatches?.[0];
  const { x, y } = match?.coordinates ?? {};
  return typeof x === "number" && typeof y === "number"
    ? { latitude: y, longitude: x }
    : null;
}

/** Where a place is, from OpenStreetMap (parks and other named places), or null. */
async function osmLookup(place, near) {
  // Nominatim asks for no more than one request a second, from a named app.
  await sleep(1100);
  const params = new URLSearchParams({
    q: place,
    format: "jsonv2",
    limit: "1",
    countrycodes: "us",
  });
  // Near the region's other AOs: only within about 80 km of them.
  if (near) {
    const d = NEAR_DEGREES;
    params.set(
      "viewbox",
      [
        near.longitude - d,
        near.latitude + d,
        near.longitude + d,
        near.latitude - d,
      ].join(","),
    );
    params.set("bounded", "1");
  }
  const response = await fetch(
    `https://nominatim.openstreetmap.org/search?${params}`,
    { headers: { "User-Agent": "Rocket F3 Q planner, AO weather lookup" } },
  );
  if (!response.ok) return null;
  const [found] = await response.json();
  const latitude = Number(found?.lat);
  const longitude = Number(found?.lon);
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { latitude, longitude }
    : null;
}

/** How far around a region's AOs (degrees) a place is looked for: about 80 km. */
const NEAR_DEGREES = 0.75;
/** Farther than this (km) from the rest of its region's AOs, an AO's place is taken as wrong. */
const FAR_KM = 100;

/** How many of its AOs' places a region needs known before they say where it is. */
const MIN_OWN_PLACES = 4;

/** The distance between two points in km. */
function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** The middle of some points (the median of each coordinate, so one far-off point doesn't move it). */
function middle(points) {
  if (points.length === 0) return null;
  const median = (values) => {
    const sorted = [...values].sort((x, y) => x - y);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  return {
    latitude: median(points.map((p) => p.latitude)),
    longitude: median(points.map((p) => p.longitude)),
  };
}

/** The most addresses looked up in one run (the rest wait for the next night). */
const MOST_LOOKUPS = 150;
/** How long before an address that couldn't be found is tried again. */
const RETRY_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Lookups made before this used a park's name alone, which can land in another state (Oak Meadow
 * Park, Sacramento was found in Wisconsin); those are looked up again once with the AO's city.
 */
const LOOKUPS_SINCE = Date.parse("2026-11-25T00:00:00Z");

/**
 * Where an AO is: a street address (the sheet's own, beside the place's name) from the Census
 * geocoder; otherwise its place's name in its city from OpenStreetMap, or failing that the city
 * itself (near enough for the weather). With no city known, the place's name alone. Once some
 * of the region's AOs are known, only places near them count ("Galt" is also in Iowa).
 */
async function locate(address, city, fullStreet, near) {
  // A street address found far from the region's other AOs is taken as wrong.
  const census = async (street) => {
    const found = await censusLookup(street);
    return found && (!near || kmBetween(found, near) <= FAR_KM) ? found : null;
  };
  if (fullStreet && /\d/.test(fullStreet) && /,/.test(fullStreet)) {
    const found = await census(fullStreet);
    if (found) return found;
  }
  const street = streetAddress(address);
  const inCity = city && !street.toLowerCase().includes(city.toLowerCase());
  return (
    (/\d/.test(street) && /,/.test(street) && (await census(street))) ||
    (city
      ? (await osmLookup(inCity ? `${street}, ${city}` : street, near)) ||
        (await osmLookup(city, near))
      : (await osmLookup(street, near)) ||
        (street !== address ? await osmLookup(address, near) : null))
  );
}

/** Looks up where every AO is that isn't known yet, for its weather. */
async function locateSites(addresses) {
  const known = new Map(
    (
      await supabase(
        "place_coordinates?select=address,latitude,longitude,looked_up_at",
      )
    ).map((p) => [p.address, p]),
  );
  // Where to look for each region's AOs: the middle of those already known. A region with only a
  // few known can't be trusted to place itself (two of DryCreek's three were found in Galt, Iowa),
  // so it uses the middle of every region's AOs instead.
  const byRegion = new Map();
  const everywhere = [];
  for (const [key, { region }] of addresses) {
    const kept = known.get(key);
    if (kept?.latitude == null || kept.longitude == null) continue;
    byRegion.set(region, [...(byRegion.get(region) ?? []), kept]);
    everywhere.push(kept);
  }
  const overall = middle(everywhere);
  const nearOf = (region) => {
    const points = byRegion.get(region) ?? [];
    return points.length >= MIN_OWN_PLACES ? middle(points) : overall;
  };
  const wanted = [...addresses.entries()].filter(([key, { region }]) => {
    const kept = known.get(key);
    const centre = nearOf(region);
    return (
      !kept ||
      Date.parse(kept.looked_up_at) < LOOKUPS_SINCE ||
      (kept.latitude === null &&
        Date.now() - Date.parse(kept.looked_up_at) > RETRY_MS) ||
      // Far from the rest of its region (a same-named place in another state): look again.
      (kept.latitude !== null && centre && kmBetween(kept, centre) > FAR_KM)
    );
  });
  let found = 0;
  for (const [key, { address, city, street, region }] of wanted.slice(
    0,
    MOST_LOOKUPS,
  )) {
    let place = null;
    try {
      place = await locate(address, city, street, nearOf(region));
    } catch (error) {
      console.log(`::warning::Couldn't look up "${address}": ${error.message}`);
      continue;
    }
    if (place) found++;
    await supabase(
      "place_coordinates",
      {
        address: key,
        latitude: place?.latitude ?? null,
        longitude: place?.longitude ?? null,
        looked_up_at: new Date().toISOString(),
      },
      "POST",
      { Prefer: "resolution=merge-duplicates" },
    );
  }
  console.log(
    `AO locations: ${addresses.size} AOs, ${wanted.length} to look up, found ${found} of ${Math.min(wanted.length, MOST_LOOKUPS)}.`,
  );
}

const regions = await supabase(
  "regions?select=id,name,sheet_id,config&order=name",
);
let failures = 0;
/** Every AO's address, city and region, by its key, for looking up where they are. */
const siteAddresses = new Map();
for (const region of regions) {
  try {
    const data = await readRegion(region);
    for (const site of data.sites)
      if (site.address?.trim())
        siteAddresses.set(placeKey(site.address), {
          address: site.address.trim(),
          region: region.id,
          ...data.places.get(site.address.trim()),
        });
    await supabase("rpc/replace_region_data", {
      p_region: region.id,
      p_sites: data.sites,
      p_roster: data.roster,
      p_regulars: data.regulars,
      p_stats: data.stats,
    });
    await supabase(
      `regions?id=eq.${region.id}`,
      { latest_post_on: data.latestPostOn },
      "PATCH",
    );
    // The region's own Exicon is optional; a problem with it doesn't fail the region's sync.
    let exicon = "no Exicon tab";
    try {
      const entries = await readRegionExicon(region);
      if (entries) {
        await supabase("rpc/replace_region_exicon", {
          p_region: region.id,
          p_entries: entries,
        });
        exicon = `${entries.length} Exicon entries`;
      }
    } catch (error) {
      exicon = `Exicon not read (${error.message})`;
      console.log(`::warning::${region.name}: ${exicon}`);
    }
    console.log(
      `${region.name}: ${exicon}, ${data.sites.length} AOs, ${data.roster.length} PAX, ${data.regulars.length} regulars, ${data.stats.length} totals, latest post ${data.latestPostOn ?? "none"}`,
    );
  } catch (error) {
    failures++;
    console.log(`::warning::${region.name}: ${error.message}`);
    await supabase("rpc/record_region_sync_error", {
      p_region: region.id,
      p_error: error.message.slice(0, 500),
    }).catch(() => {});
  }
}

console.log(
  `Synced ${regions.length - failures} of ${regions.length} regions.`,
);
// Where the AOs are, for their weather. A problem here doesn't fail the sync.
try {
  await locateSites(siteAddresses);
} catch (error) {
  console.log(`::warning::AO locations not looked up: ${error.message}`);
}
// Fail the run only when nothing could be synced, so one broken custom region doesn't mark every
// night red; its error is shown in that region's Settings.
if (regions.length > 0 && failures === regions.length) process.exit(1);
