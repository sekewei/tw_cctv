// Daily camera-list update for GitHub Actions (also runnable locally:
// `node scripts/update-cameras.mjs`).
// - Highway Bureau (交通部公路局) open-data XML -> THB_ROWS in index.html
// - Curated scenic YouTube streams (data/scenic.json) re-checked via
//   YouTube oEmbed; streams that stop resolving or stop allowing
//   embedding are dropped for that day (they return if they recover,
//   because data/scenic.json keeps the full curated list, including
//   each scenic camera's lat/lon/approx map coordinates).
// - TDX (交通部運輸資料流通服務) CCTV: Freeway + Taipei City, via
//   OAuth client credentials from TDX_CLIENT_ID / TDX_CLIENT_SECRET
//   environment variables (GitHub Actions Secrets). Rows go to
//   TDX_ROWS in index.html.
// Safety: if the Highway Bureau list looks broken (<500 rows) or every
// oEmbed check fails at the network level, the old index.html is kept
// and the script exits non-zero / keeps the full curated list. If TDX
// is unreachable or the keys are missing/wrong, the previous TDX_ROWS
// already in index.html are kept as-is and the rest still updates.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const THB_URL = "https://cctv-maintain.thb.gov.tw/opendataCCTVs.xml";
const COUNTY_ORDER = [
  "臺北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣",
  "臺中市", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣", "臺南市",
  "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "臺東縣", "澎湖縣", "金門縣", "連江縣",
];
const COUNTY_POLYGONS = JSON.parse(readFileSync(join(root, "data/counties.json"), "utf8"));
const SCENIC_CAMS = JSON.parse(readFileSync(join(root, "data/scenic.json"), "utf8"));

function pointInRing(x, y, ring) {
  let inside = false;
  let j = ring.length - 1;
  for (let i = 0; i < ring.length; i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    j = i;
  }
  return inside;
}

function countyOf(lon, lat) {
  for (const county of COUNTY_ORDER) {
    const rings = COUNTY_POLYGONS[county];
    if (rings?.some((ring) => pointInRing(lon, lat, ring))) return county;
  }
  let best = "新北市", bestDist = Infinity;
  for (const county of COUNTY_ORDER) {
    for (const ring of COUNTY_POLYGONS[county] ?? []) {
      for (const point of ring) {
        const d = (point[0] - lon) ** 2 + (point[1] - lat) ** 2;
        if (d < bestDist) { bestDist = d; best = county; }
      }
    }
  }
  return best;
}

function cleanName(description, road, mile) {
  const base = description.replace(/\s+/g, " ").trim();
  if (road && mile && !base.includes(mile)) return `${road} ${mile}・${base}`;
  return base;
}

function parseThbXml(xml) {
  const rows = [];
  for (const block of xml.split("<CCTV>").slice(1)) {
    const field = (tag) => {
      const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
      return m?.[1]?.trim() ?? "";
    };
    const id = field("CCTVID");
    const streamUrl = field("VideoStreamURL");
    if (!id || !streamUrl.startsWith("https://")) continue;
    const lat = Number(field("PositionLat"));
    const lon = Number(field("PositionLon"));
    const road = field("RoadName");
    const mile = field("LocationMile");
    const description = field("SurveillanceDescription");
    const county = Number.isFinite(lat) && Number.isFinite(lon) ? countyOf(lon, lat) : "新北市";
    const name = description ? cleanName(description, road, mile) : `${road} ${mile}`.trim();
    // [name, countyIndex, streamUrl, road, snapshotUrl, id, lat, lon]
    // id stays null so the page keeps using streamUrl as the id and
    // existing browser favorites do not break. lat/lon feed the OSM map.
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) &&
      lat > 21.5 && lat < 26.6 && lon > 118 && lon < 122.2;
    rows.push([name, COUNTY_ORDER.indexOf(county), streamUrl, road || null,
               field("VideoImageURL") || null, null,
               hasCoords ? Math.round(lat * 1e5) / 1e5 : null,
               hasCoords ? Math.round(lon * 1e5) / 1e5 : null]);
  }
  return rows;
}

async function checkScenic() {
  const checked = await Promise.all(SCENIC_CAMS.map(async (cam) => {
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${cam.youtubeId}`)}&format=json`);
      return { cam, alive: res.ok };
    } catch {
      return { cam, alive: null };
    }
  }));
  const allUnknown = checked.every((c) => c.alive === null);
  if (allUnknown) console.log("oEmbed 全部連不上，保留完整精選清單");
  return checked.filter((c) => allUnknown || c.alive).map((c) => c.cam);
}


// ---- TDX: Freeway + Taipei City CCTV ----
const TDX_TOKEN_URL = process.env.TDX_TOKEN_URL ||
  "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token";
const TDX_API_BASE = process.env.TDX_API_BASE || "https://tdx.transportdata.tw/api/basic";

function tdxRowsFromCctvs(cctvs, sourceLabel, idPrefix, fixedCounty) {
  const rows = [];
  for (const c of cctvs ?? []) {
    const streamUrl = (c.VideoStreamURL ?? "").trim();
    const snapshotUrl = (c.VideoImageURL ?? "").trim() || null;
    if (!c.CCTVID || (!streamUrl.startsWith("https://") && !snapshotUrl)) continue;
    const lat = Number(c.PositionLat), lon = Number(c.PositionLon);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) &&
      lat > 21.5 && lat < 26.6 && lon > 118 && lon < 122.2;
    const county = fixedCounty ?? (hasCoords ? countyOf(lon, lat) : null);
    if (!county) continue;
    const road = (c.RoadName ?? "").trim() || null;
    const mile = (c.LocationMile ?? "").trim();
    const desc = (c.SurveillanceDescription ?? "").replace(/\s+/g, " ").trim();
    const name = desc ? cleanName(desc, road, mile)
      : [road, mile].filter(Boolean).join(" ") || c.CCTVID;
    // [name, countyIndex, streamUrl, road, snapshotUrl, id, lat, lon, source]
    rows.push([name, COUNTY_ORDER.indexOf(county),
               streamUrl.startsWith("https://") ? streamUrl : snapshotUrl,
               road, snapshotUrl, `${idPrefix}-${c.CCTVID}`,
               hasCoords ? Math.round(lat * 1e5) / 1e5 : null,
               hasCoords ? Math.round(lon * 1e5) / 1e5 : null,
               sourceLabel]);
  }
  return rows;
}

async function fetchTdxRows(existingUrls) {
  const clientId = process.env.TDX_CLIENT_ID;
  const clientSecret = process.env.TDX_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("TDX_CLIENT_ID / TDX_CLIENT_SECRET 未設定");
  }
  const tokenRes = await fetch(TDX_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!tokenRes.ok) throw new Error(`TDX token 取得失敗（HTTP ${tokenRes.status}）`);
  const { access_token: token } = await tokenRes.json();
  if (!token) throw new Error("TDX token 回應沒有 access_token");
  const getCctvs = async (path) => {
    const res = await fetch(`${TDX_API_BASE}${path}?$format=JSON`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`TDX ${path} 下載失敗（HTTP ${res.status}）`);
    const data = await res.json();
    return data.CCTVs ?? [];
  };
  const [freeway, taipei] = await Promise.all([
    getCctvs("/v2/Road/Traffic/CCTV/Freeway"),
    getCctvs("/v2/Road/Traffic/CCTV/City/Taipei"),
  ]);
  const rows = [
    ...tdxRowsFromCctvs(freeway, "交通部 TDX／高速公路局", "tdx-freeway", null),
    ...tdxRowsFromCctvs(taipei, "交通部 TDX／臺北市政府", "tdx-taipei", "臺北市"),
  ];
  // Dedupe against the Highway Bureau list and within TDX itself.
  const seen = new Set(existingUrls);
  const deduped = rows.filter((r) => {
    if (seen.has(r[2]) || seen.has(r[5])) return false;
    seen.add(r[2]); seen.add(r[5]);
    return true;
  });
  return {
    rows: deduped,
    freeway: deduped.filter((r) => r[5].startsWith("tdx-freeway-")).length,
    taipei: deduped.filter((r) => r[5].startsWith("tdx-taipei-")).length,
  };
}

function existingTdxRows(html) {
  const m = html.match(/var TDX_ROWS = (\[.*?\]);/s);
  if (!m) return [];
  try { return JSON.parse(m[1]); } catch { return []; }
}

const res = await fetch(THB_URL);
if (!res.ok) throw new Error(`公路局開放資料下載失敗（HTTP ${res.status}），保留舊清單`);
const thbRows = parseThbXml(await res.text());
if (thbRows.length < 500) {
  throw new Error(`公路局清單只讀到 ${thbRows.length} 支，數量不對，保留舊清單`);
}
const curated = await checkScenic();

const indexPath = join(root, "index.html");
const oldHtml = readFileSync(indexPath, "utf8");
let tdx = { rows: existingTdxRows(oldHtml), freeway: 0, taipei: 0 };
tdx.freeway = tdx.rows.filter((r) => String(r[5]).startsWith("tdx-freeway-")).length;
tdx.taipei = tdx.rows.filter((r) => String(r[5]).startsWith("tdx-taipei-")).length;
try {
  const fresh = await fetchTdxRows(thbRows.map((r) => r[2]));
  if (fresh.rows.length < 50) {
    console.log(`TDX 只讀到 ${fresh.rows.length} 支，數量不對，保留舊 TDX 清單 ${tdx.rows.length} 支`);
  } else {
    tdx = fresh;
    console.log(`TDX 更新：國道 ${tdx.freeway} 支、臺北市 ${tdx.taipei} 支`);
  }
} catch (err) {
  console.log(`TDX 更新失敗（${err.message}），保留舊 TDX 清單 ${tdx.rows.length} 支`);
}
const scenic = curated.filter((c) => c.category === "scenic").length;
const trafficCurated = curated.length - scenic;

const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Taipei" }));
const pad = (n) => String(n).padStart(2, "0");
const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const asOf = `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

const path = indexPath;
let html = oldHtml;
const replaceOnce = (re, replacement, label) => {
  if (!re.test(html)) throw new Error(`index.html 找不到 ${label}，停止更新`);
  html = html.replace(re, replacement);
};
replaceOnce(/var CATALOG_DATE = "[^"]*";/, `var CATALOG_DATE = "${date}";`, "CATALOG_DATE");
replaceOnce(/var CATALOG_AS_OF = "[^"]*";/, `var CATALOG_AS_OF = "${asOf}";`, "CATALOG_AS_OF");
replaceOnce(/var CURATED = \[.*?\];/s, `var CURATED = ${JSON.stringify(curated)};`, "CURATED");
replaceOnce(/var THB_ROWS = \[.*?\];/s, `var THB_ROWS = ${JSON.stringify(thbRows)};`, "THB_ROWS");
replaceOnce(/var TDX_ROWS = \[.*?\];/s, `var TDX_ROWS = ${JSON.stringify(tdx.rows)};`, "TDX_ROWS");
replaceOnce(/精選 YouTube 直播共 \d+ 支，其中風景 \d+ 支、交通 \d+ 支/,
  `精選 YouTube 直播共 ${curated.length} 支，其中風景 ${scenic} 支、交通 ${trafficCurated} 支`,
  "頁尾精選數量");
writeFileSync(path, html);
console.log(`更新完成 ${asOf}：公路局 ${thbRows.length} 支，TDX ${tdx.rows.length} 支（國道 ${tdx.freeway}、臺北市 ${tdx.taipei}），精選 ${curated.length} 支（風景 ${scenic}、交通 ${trafficCurated}），共 ${thbRows.length + tdx.rows.length + curated.length} 支`);
