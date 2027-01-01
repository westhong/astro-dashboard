/* 極光頁。首次開啟分頁才載入。判讀規則全部在 L（純函數，可用 node 測試）。
   門檻來源：NOAA SWPC「Tips on Viewing the Aurora」——南界對照表；南界在觀測者以北 4–5° 仍容易看見；
   NOAA 30-minute forecast 頁——極光明亮且條件合適時可在 1000 km（約 9°）外看見。 */
(function (root) {
'use strict';
const MIN = 60000, HOUR = 60 * MIN, RAD = Math.PI / 180;
const EDGE = [66.5, 64.5, 62.4, 60.4, 58.3, 56.3, 54.2, 52.2, 50.1, 48.1];
const LOW = 4.5, FAR = 9, OV_MIN = 10, STALE = 20 * MIN;
const MODELS = [['ecmwf_ifs025', 'ECMWF'], ['gem_seamless', 'GEM'], ['icon_seamless', 'ICON'], ['gfs_seamless', 'GFS']];
const HOME = { lat: 51.18, lon: -115.57 };
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;

const L = {
  edgeForKp(kp) {
    if (num(kp) === null) return null;
    const k = Math.max(0, Math.min(9, kp)), i = Math.min(8, Math.floor(k));
    return EDGE[i] + (EDGE[i + 1] - EDGE[i]) * (k - i);
  },
  /* d = 南界在觀測者以北多少度；3 頭頂、2 北方低空、1 更低更遠、0 範圍外 */
  band(d) { return num(d) === null ? null : d <= 0 ? 3 : d <= LOW ? 2 : d <= FAR ? 1 : 0; },
  mlat(grid, lat, lon) {
    if (!grid) return null;
    const x = ((((lon - grid.lon0) % 360) + 360) % 360) / grid.dlon, y = (lat - grid.lat0) / grid.dlat;
    if (y < 0) return null;
    const i = Math.floor(x) % grid.nlon, j = Math.min(grid.nlat - 2, Math.floor(y)), f = x - Math.floor(x), g = Math.min(1, y - j);
    const at = (a, b) => grid.v[b * grid.nlon + a % grid.nlon];
    const p = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
    if (p.some(v => num(v) === null)) return null;
    return (p[0] * (1 - f) + p[1] * f) * (1 - g) + (p[2] * (1 - f) + p[3] * f) * g;
  },
  utc(tag) { const s = String(tag).replace(' ', 'T'); return Date.parse(/Z$|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z'); },
  /* 報告自帶當地時間與 UTC，直接取差，不依賴手機的時區資料庫 */
  offset(report) {
    const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/.exec(report.generated_at || '');
    const u = Date.parse(report.generated_utc || '');
    if (!m || !Number.isFinite(u)) return null;
    return Math.round((Date.parse(m[1] + 'T' + m[2] + 'Z') - u) / (15 * MIN)) * 15 * MIN;
  },
  hourMs(nightDate, hhmm, offset) {
    const [h, m] = hhmm.split(':').map(Number);
    return Date.parse(nightDate + 'T00:00:00Z') + (h < 12 ? 24 * HOUR : 0) + h * HOUR + m * MIN - offset;
  },
  kpAt(rows, ms) {
    const r = (rows || []).find(x => { const t = L.utc(x.time_tag); return t <= ms && ms < t + 3 * HOUR; });
    return r ? num(r.kp) : null;
  },
  clouds(hour) {
    return MODELS.map(([k]) => { const m = hour && hour.cloud_models && hour.cloud_models[k]; return m && m.usable !== false ? num(m.effective) : null; });
  },
  cloudState(values) {
    const v = values.filter(x => num(x) !== null);
    if (v.length < 3) return 'nodata';
    if (v.filter(x => x >= 70).length >= 3) return 'cloudy';
    if (v.filter(x => x <= 30).length >= 3) return 'clear';
    return 'split';
  },
  hours(report, offset) {
    /* 各機位的起訖時間不同，要取聯集，再按時間配對，不可用次序 */
    const all = new Set();
    for (const l of report.locations || []) if (!l.error) for (const h of l.hourly || []) all.add(h.time);
    return [...all].map(t => ({ t, ms: L.hourMs(report.night_date, t, offset) })).sort((a, b) => a.ms - b.ms);
  },
  cloudsAt(loc, time) { return L.clouds((loc.hourly || []).find(h => h.time === time)); },
  verdict(report, rows, grid, now) {
    const offset = L.offset(report);
    if (offset === null) return { code: 'noreport' };
    const cells = [];
    for (const loc of report.locations || []) {
      if (loc.error || !loc.hourly || !loc.darkness_window || !loc.darkness_window.start) continue;
      const a = L.hourMs(report.night_date, loc.darkness_window.start, offset), b = L.hourMs(report.night_date, loc.darkness_window.end, offset);
      const ml = L.mlat(grid, loc.lat, loc.lon);
      loc.hourly.forEach(h => {
        const ms = L.hourMs(report.night_date, h.time, offset);
        if (ms < a || ms >= b || ms + HOUR <= now) return;
        const kp = L.kpAt(rows, ms), e = L.edgeForKp(kp);
        const q = L.clouds(h).filter(x => x !== null);
        cells.push({ loc, t: h.time, ms, kp, mean: q.length ? q.reduce((s, x) => s + x, 0) / q.length : 99, band: e === null || ml === null ? null : L.band(e - ml), cloud: L.cloudState(L.clouds(h)) });
      });
    }
    if (!cells.length) return { code: 'nohours' };
    const known = cells.filter(c => c.band !== null);
    if (!known.length) return { code: 'nokp' };
    const reach = known.filter(c => c.band > 0), peak = Math.max(...known.map(c => c.kp));
    if (!reach.length) return { code: 'far', peak };
    const rank = { clear: 3, split: 2, nodata: 1, cloudy: 0 };
    const top = Math.max(...reach.map(c => rank[c.cloud])), pool = reach.filter(c => rank[c.cloud] === top);
    const band = Math.max(...pool.map(c => c.band)), best = pool.filter(c => c.band === band);
    let run = [], score = -1;   /* 時段越長、平均雲量越低越好 */
    for (let s = 0; s < best.length;) {
      let e = s + 1;
      while (e < best.length && best[e].loc === best[s].loc && best[e].ms === best[e - 1].ms + HOUR) e++;
      const part = best.slice(s, e), v = part.reduce((n, c) => n + 101 - c.mean, 0);
      if (v > score) { run = part; score = v; }
      s = e;
    }
    return { code: run[0].cloud, band, peak, loc: run[0].loc, from: run[0].t, to: L.plusHour(run[run.length - 1].t) };
  },
  plusHour(t) { return String((+t.slice(0, 2) + 1) % 24).padStart(2, '0') + t.slice(2); },
  chances(band, cloud) {
    if (band === null || band === undefined) return ['資料不足', '資料不足'];
    if (band > 0 && cloud === 'cloudy') return ['被雲阻擋', '被雲阻擋'];
    return [['很低', '很低'], ['偏低', '很低'], ['有機會', '偏低'], ['機會高', '有機會']][band];
  },
  ovGrid(raw) { const g = {}; for (const c of raw.coordinates || []) if (c[1] >= 20 && c[2] > 0) g[(c[0] % 360) * 200 + c[1]] = c[2]; return g; },
  ovAt(g, lat, lon) {
    lon = ((lon % 360) + 360) % 360;
    const x = Math.floor(lon), y = Math.floor(lat), f = lon - x, h = lat - y, v = (a, b) => g[(a % 360) * 200 + b] || 0;
    return (v(x, y) * (1 - f) + v(x + 1, y) * f) * (1 - h) + (v(x, y + 1) * (1 - f) + v(x + 1, y + 1) * f) * h;
  },
  /* 「現在」：同一經度（±2° 平均）由南向北，OVATION 首次達 10% 的位置當作南界 */
  nowState(g, grid, at) {
    const avg = la => [-2, -1, 0, 1, 2].reduce((s, d) => s + L.ovAt(g, la, at.lon + d), 0) / 5;
    const me = L.mlat(grid, at.lat, at.lon);
    if (me === null) return { band: null };
    for (let la = 30; la <= 85; la += 0.5) if (avg(la) >= OV_MIN) return { band: L.band(L.mlat(grid, la, at.lon) - me), over: Math.round(avg(at.lat)) };
    return { band: 0, over: Math.round(avg(at.lat)) };
  },
  sunAlt(ms, lat, lon) {
    const d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
    const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = 23.439 * RAD;
    const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), de = Math.asin(Math.sin(e) * Math.sin(l));
    const ha = (280.46061837 + 360.98564736629 * d + lon) * RAD - ra;
    return Math.asin(Math.sin(lat * RAD) * Math.sin(de) + Math.cos(lat * RAD) * Math.cos(de) * Math.cos(ha)) / RAD;
  },
  latestActive(rows, key) {
    return (rows || []).filter(r => r.active === true && num(r[key]) !== null).sort((a, b) => L.utc(b.time_tag) - L.utc(a.time_tag))[0] || null;
  },
  stale(tag, now) { const t = L.utc(tag); return !Number.isFinite(t) || now - t > STALE; }
};
if (typeof module !== 'undefined' && module.exports) { module.exports = L; return; }

/* ───────── 畫面 ───────── */
const NOAA = 'https://services.swpc.noaa.gov/';
const SRC = { kp: 'products/noaa-planetary-k-index-forecast.json', ov: 'json/ovation_aurora_latest.json', kp1: 'json/planetary_k_index_1m.json', mag: 'json/rtsw/rtsw_mag_1m.json', wind: 'json/rtsw/rtsw_wind_1m.json' };
const CSS = `
.au-map{position:relative;margin:0 -16px;overflow:hidden;background:#04060c}.au-map canvas{display:block;width:100%;height:520px}
.au-clock{position:absolute;left:16px;top:12px;text-shadow:0 1px 6px #000;pointer-events:none}.au-clock b{display:block;font-size:1.75rem;line-height:1.1}.au-clock span{font-size:.8rem}
.au-say{position:absolute;inset:auto 0 0;padding:84px 16px 6px;pointer-events:none;background:linear-gradient(rgba(8,12,22,0),rgba(8,12,22,.9) 48%,#080c16)}
.au-say .e{font-size:.76rem;font-weight:700}.au-say h2{font-size:1.55rem;line-height:1.3;margin:2px 0 5px}.au-say p{font-size:.9rem;line-height:1.55;color:#ccd4e4}
.au-two{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:13px 0 12px}.au-two div{border:1px solid var(--card-border);background:var(--card);border-radius:14px;padding:10px 12px}.au-two span,.au-dim{font-size:.74rem;color:var(--text-dim)}.au-two b{display:block;font-size:1.06rem}
.au-seg{display:flex;gap:4px;background:var(--card);border:1px solid var(--card-border);border-radius:14px;padding:4px;margin-bottom:14px}.au-seg button{flex:1;min-height:42px;border:0;border-radius:11px;background:none;color:var(--text-dim);font:600 .88rem inherit;font-family:inherit;cursor:pointer}.au-seg .on{background:rgba(125,211,252,.16);color:var(--accent)}
.au-row{display:flex;align-items:center;font-size:.7rem;color:var(--text-dim);margin-bottom:3px}.au-row>span{width:52px;flex:none}.au-row>div{flex:1;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px}.au-row i{display:block;height:12px;border-radius:2px;text-align:center;font-style:normal;line-height:12px}
.au-bars>div{height:62px;align-items:end}.au-bars i{height:auto;border-radius:3px 3px 0 0}.au-bars{align-items:flex-end;margin-bottom:7px}
#auR{display:block;width:calc(100% - 52px);height:42px;margin-left:52px;accent-color:var(--accent)}.au-ax{display:flex;justify-content:space-between;margin:-4px 0 8px 52px;font-size:.7rem;color:var(--text-dim)}
.au-h{font-size:.95rem;margin:18px 0 4px}.au-spot{display:flex;width:100%;justify-content:space-between;align-items:center;gap:10px;min-height:54px;padding:8px 0;border:0;border-top:1px solid var(--card-border);background:none;color:var(--text);font-family:inherit;text-align:left;cursor:pointer}.au-spot b{font-size:.9rem}.au-spot.on b{color:var(--accent)}
.au-dots{display:flex;gap:4px;flex:none}.au-dots i{width:13px;height:13px;border:1px solid #66708a;border-radius:50%;font:9px/11px sans-serif;text-align:center;color:var(--text-dim)}
.au-more{width:100%;min-height:42px;border:0;border-top:1px solid var(--card-border);background:none;color:var(--accent);font-family:inherit;font-size:.8rem;cursor:pointer}
.au-sw summary{min-height:44px;display:flex;align-items:center;color:var(--accent);font-size:.85rem;cursor:pointer}.au-num{display:grid;grid-template-columns:repeat(4,1fr);text-align:center;gap:4px}.au-num b{display:block;font-size:1.12rem}.au-num span{font-size:.66rem;color:var(--text-dim)}
.au-note{font-size:.7rem;color:var(--text-dim);line-height:1.7;margin:12px 0}.au-err{font-size:.78rem;color:#fcd34d;line-height:1.6;margin:8px 0}`;
const S = { mode: null, hour: 0, loc: null, all: false, data: {}, err: {}, at: {}, map: null, report: null, timer: 0, built: false, swOpen: false, busy: {} };
const $ = id => document.getElementById(id);
const E = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const shown = () => S.view && !S.view.hidden && !document.hidden;
const name = l => E(String(l.name_zh || l.location_id).split(/[（(→]/)[0].trim());

async function getJSON(url) {
  for (let n = 0; ; n++) {
    const c = new AbortController(), k = setTimeout(() => c.abort(), 20000);
    try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { if (n >= 1) throw e; await new Promise(z => setTimeout(z, 1500)); }
    finally { clearTimeout(k); }
  }
}
async function need(key, force) {
  if (S.busy[key] || (!force && S.data[key] && Date.now() - S.at[key] < 4.5 * MIN)) return;
  S.busy[key] = true;
  try { const d = await getJSON(NOAA + SRC[key]); S.data[key] = key === 'ov' ? { raw: d, g: L.ovGrid(d) } : d; S.at[key] = Date.now(); S.err[key] = false; }
  catch (e) { S.data[key] = null; S.err[key] = true; }   /* 失敗不保留舊值 */
  S.busy[key] = false; paint();
}
function refresh(force) {
  need('kp', force);
  if (S.mode === 'now') need('ov', force);
  if (S.swOpen) ['kp1', 'mag', 'wind'].forEach(k => need(k, force));
}

/* ── 地圖 ── */
const C0 = [-108, 57]; let cache = null;
function project(lon, lat) {
  const l = (lon - C0[0]) * RAD, a = lat * RAD, b = C0[1] * RAD, c = Math.sin(b) * Math.sin(a) + Math.cos(b) * Math.cos(a) * Math.cos(l), k = Math.sqrt(2 / Math.max(.02, 1 + c));
  return [k * Math.cos(a) * Math.sin(l), -k * (Math.cos(b) * Math.sin(a) - Math.sin(b) * Math.cos(a) * Math.cos(l))];
}
function unproject(x, y) {
  y = -y; const r = Math.hypot(x, y), b = C0[1] * RAD; if (r < 1e-6) return C0; if (r >= 2) return null;
  const c = 2 * Math.asin(r / 2);
  return [C0[0] + Math.atan2(x * Math.sin(c), r * Math.cos(b) * Math.cos(c) - y * Math.sin(b) * Math.sin(c)) / RAD, Math.asin(Math.cos(c) * Math.sin(b) + y * Math.sin(c) * Math.cos(b) / r) / RAD];
}
const ease = (a, b, x) => { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
function draw() {
  const cv = $('auC'); if (!cv || !S.map || !cv.clientWidth) return;
  const w = cv.clientWidth, h = 520, r = Math.min(3, window.devicePixelRatio || 1), k = Math.max(w, 390) * 1.5, cx = w * .57, cy = h * .42;
  const X = p => cx + p[0] * k, Y = p => cy + p[1] * k, M = S.map;
  cv.width = Math.round(w * r); cv.height = Math.round(h * r);
  const c = cv.getContext('2d'); c.scale(r, r); c.fillStyle = '#04060c'; c.fillRect(0, 0, w, h);
  const W = Math.round(w / 2), H = h / 2;
  if (!cache || cache.w !== w) {   /* 每個像素的經緯度與磁緯只算一次，拖動時間才會順暢 */
    cache = { w, geo: new Float32Array(W * H * 2), ml: new Float32Array(W * H), path: {} };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const q = unproject((x * 2 + 1 - cx) / k, (y * 2 + 1 - cy) / k), i = y * W + x; const m = q && L.mlat(M.mlat, q[1], q[0]); cache.geo[2 * i] = q ? q[0] : 0; cache.geo[2 * i + 1] = q ? q[1] : -90; cache.ml[i] = m === null ? NaN : m; }
    for (const [n, close] of [['land', 1], ['lakes', 1], ['states', 0], ['borders', 0]]) { const P = cache.path[n] = new Path2D(); M[n].forEach(g => { g.forEach((q, i) => { const p = project(q[0], q[1]); i ? P.lineTo(X(p), Y(p)) : P.moveTo(X(p), Y(p)); }); if (close) P.closePath(); }); }
  }
  const P = cache.path; c.fillStyle = '#171c28'; c.fill(P.land); c.fillStyle = '#04060c'; c.fill(P.lakes);
  const now = S.mode === 'now', edge = now ? null : L.edgeForKp(kpHere()), ov = now && S.data.ov;
  if (edge !== null || ov) {
    const t = document.createElement('canvas'); t.width = W; t.height = H; const tc = t.getContext('2d'), im = tc.createImageData(W, H), d = im.data;
    for (let i = 0; i < W * H; i++) {
      let G = 0, V = 0; const m = cache.ml[i];
      if (now) { if (cache.geo[2 * i + 1] > 20) G = .9 * Math.min(1, Math.pow(L.ovAt(ov.g, cache.geo[2 * i + 1], cache.geo[2 * i]) / 50, .75)); }
      else if (m === m) { G = .85 * ease(edge - 1, edge + 3, m) * (1 - ease(edge + 5, edge + 12, m)); V = .44 * ease(edge - FAR, edge - LOW + 1.5, m) * (1 - ease(edge - .5, edge + 2, m)); }
      const A = G + V * (1 - G); if (A < .004) continue; const q = G / A, j = i * 4;
      d[j] = (70 + 60 * G) * q + 150 * (1 - q); d[j + 1] = 245 * q + 110 * (1 - q); d[j + 2] = (140 + 30 * G) * q + 255 * (1 - q); d[j + 3] = 255 * A;
    }
    tc.putImageData(im, 0, 0); c.imageSmoothingQuality = 'high'; c.drawImage(t, 0, 0, w, h);
  }
  for (const [n, col, lw] of [['states', 'rgba(190,205,230,.17)', .7], ['borders', 'rgba(200,215,240,.4)', 1], ['land', 'rgba(190,205,230,.34)', .8]]) { c.strokeStyle = col; c.lineWidth = lw; c.stroke(P[n]); }
  const taken = [[0, 0, 150, 76], [0, h - 190, w, h]];
  const text = (s, x, y, z, col, al) => { c.font = '700 ' + z + 'px "PingFang TC","Microsoft JhengHei","Noto Sans TC",sans-serif'; c.textAlign = al; const q = c.measureText(s).width, l = al === 'left' ? x : al === 'right' ? x - q : x - q / 2, b = [l - 3, y - z, l + q + 3, y + 5];
    if (b[0] < 0 || b[2] > w || taken.some(o => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3])) return false;
    taken.push(b); c.lineWidth = 3.5; c.lineJoin = 'round'; c.strokeStyle = 'rgba(4,6,12,.85)'; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); return true; };
  const me = project(HOME.lon, HOME.lat), mx = X(me), my = Y(me);
  c.fillStyle = 'rgba(255,255,255,.2)'; c.beginPath(); c.arc(mx, my, 13, 0, 7); c.fill(); c.fillStyle = '#0a0e1a'; c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.beginPath(); c.arc(mx, my, 6, 0, 7); c.fill(); c.stroke();
  taken.push([mx - 13, my - 13, mx + 13, my + 13]); text('你 · Banff', mx - 16, my + 5, 14, '#fff', 'right');
  if (edge !== null) for (const [m, s, col] of [[edge + 3.5, '可能在頭頂', '#eafff3'], [edge - 4.2, '只在北方低空', '#dccfff']])
    lons: for (const lo of [-97, -92, -102, -87]) for (let la = 30; la < 85; la += .2) if (L.mlat(M.mlat, la, lo) >= m) { const p = project(lo, la); if (text(s, X(p), Y(p) + 5, 14, col, 'center')) break lons; break; }
  for (const [s, lo, la] of [['Edmonton', -113.49, 53.55], ['Jasper', -118.08, 52.87], ['Yellowknife', -114.37, 62.45], ['Vancouver', -123.1, 49.28], ['Winnipeg', -97.14, 49.9], ['Fairbanks', -147.7, 64.84], ['Denver', -104.99, 39.74]]) {
    const p = project(lo, la), x = X(p), y = Y(p); if (x < 4 || x > w - 4 || y < 8 || y > h - 190) continue;
    if (text(s, x + 6, y + 4, 11, '#c9d3e6', 'left')) { c.fillStyle = '#dfe7f5'; c.beginPath(); c.arc(x, y, 2, 0, 7); c.fill(); }
  }
}

/* ── 文字 ── */
const hours = () => S.report && S.off !== null ? L.hours(S.report, S.off) : [];
const kpHere = () => { const h = hours()[S.hour]; return h ? L.kpAt(S.data.kp, h.ms) : null; };
const good = () => S.report ? (S.report.locations || []).filter(l => !l.error && l.hourly && l.hourly.length) : [];
const clock = ms => S.off === null ? '—' : new Date(ms + S.off).toISOString().slice(11, 16);
const cloudZh = v => { const s = L.cloudState(v), n = v.filter(x => x !== null).length; return s === 'nodata' ? '雲量資料不足' : s === 'cloudy' ? v.filter(x => x >= 70).length + '/' + n + ' 模型報多雲' : s === 'clear' ? v.filter(x => x !== null && x <= 30).length + '/' + n + ' 模型報少雲' : '模型分歧'; };
const shade = v => v === null ? 'background:none' : 'background:rgba(205,214,232,' + (.04 + v / 100 * .94).toFixed(2) + ')';
function sayNight(v) {
  const where = v.loc ? name(v.loc) + ' ' + v.from + '–' + v.to : '', sky = { 3: '極光環可能到達頭頂，先向北看，再留意頭頂。', 2: '極光可能出現在北方低空，要找北面開揚的位置。', 1: '極光只可能貼近北方地平線，較適合相機長曝光。' }[v.band];
  const c = { ok: '#5ef2a0', mid: '#fbbf24', low: '#aab4c8' };
  switch (v.code) {
    case 'clear': return [v.band === 3 ? '少雲，值得準備出發' : v.band === 2 ? '北方低空有機會' : '只適合相機碰運氣', '較佳時段：' + where + '，多數模型報少雲。' + sky, v.band === 1 ? c.mid : c.ok];
    case 'split': return ['有機會，但雲量未有共識', '可留意 ' + where + '。' + sky + '四個模型對雲量看法不一，出發前要再查。', c.mid];
    case 'cloudy': return ['極光夠近，但今晚雲太多', '所有機位的可用時段都是多數模型報多雲，不建議專程出發。', c.mid];
    case 'nodata': return ['雲量資料不足', '極光位置在可見範圍內，但可用雲量模型少於三個，暫時不能下結論。', c.mid];
    case 'far': return ['今晚機會不大', '按預報 Kp（最高 ' + v.peak.toFixed(1) + '），極光環離所有機位太遠。短暫爆發仍可能令範圍擴大。', c.low];
    case 'nokp': return ['今晚極光預報暫缺', '暫時未能取得 NOAA 的 Kp 預報，所以不畫光環，也不下結論。', c.mid];
    default: return ['今晚資料未齊', '機位報告暫時沒有可用的黑夜時段。', c.mid];
  }
}
function sayNow() {
  const o = S.data.ov, c = ['#aab4c8', '#fbbf24', '#5ef2a0', '#5ef2a0'];
  if (!o) return [S.err.ov ? '暫時未能取得實時模型' : '正在讀取實時模型…', S.err.ov ? 'NOAA OVATION 沒有回應，不會用舊資料代替。' : '', '#fbbf24', null];
  const ft = L.utc(o.raw['Forecast Time']);
  if (Date.now() - ft > STALE) return ['實時模型已過時', 'OVATION 最新一份只預測至 ' + clock(ft) + '，不能代表現在。', '#fbbf24', null];
  const n = L.nowState(o.g, S.map && S.map.mlat, HOME);
  if (n.band === null) return ['未能判斷位置', '', '#fbbf24', null];
  const day = L.sunAlt(Date.now(), HOME.lat, HOME.lon) > -6, t = ['極光環離 Banff 太遠。短暫爆發仍可能令範圍擴大。', '極光可能貼近北方地平線，較適合相機長曝光。', '極光可能在北方低空，要找北面開揚的位置。', '極光環可能在 Banff 附近上空，先向北看，再留意頭頂。'][n.band];
  if (day) return ['天色太亮，現在看不到', '模型顯示：' + t, '#aab4c8', null];
  return [['現在機會不大', '現在只適合相機碰運氣', '北方低空可能有極光', '現在值得抬頭看'][n.band], t + ' 未計及此刻雲量。', c[n.band], n.band];
}
function paint() {
  if (!S.built || !S.view || S.view.hidden) return;
  const now = S.mode === 'now', hs = hours(), locs = good(), h = hs[S.hour], loading = !now && !S.data.kp && !S.err.kp;
  const v = S.report && S.map ? L.verdict(S.report, S.data.kp, S.map.mlat, Date.now()) : { code: 'none' };
  if (!S.touched && v.loc) { S.hour = Math.max(0, hs.findIndex(x => x.t === v.from)); S.loc = v.loc.location_id; }
  if (!locs.some(l => l.location_id === S.loc)) S.loc = locs.length ? locs[0].location_id : null;
  const H = hs[S.hour], kp = kpHere(), sel = locs.find(l => l.location_id === S.loc);
  const d = S.report ? S.report.night_date.split('-').map(Number) : null, early = S.off !== null && S.report && new Date(Date.now() + S.off).toISOString().slice(0, 10) === S.report.night_date && new Date(Date.now() + S.off).getUTCHours() < 8;
  let say, ch;
  if (now) { say = sayNow(); ch = say[3] === null ? ['—', '—'] : L.chances(say[3], null); }
  else if (loading || !S.map || !S.report) { say = [S.fail ? S.fail + '暫時未能載入' : '正在讀取極光預報…', S.fail ? '請稍後再按「極光」重試。' : '', S.fail ? '#fbbf24' : '#aab4c8']; ch = ['—', '—']; }
  else { say = sayNight(v); ch = v.code === 'far' ? L.chances(0) : v.band ? L.chances(v.band, v.code) : ['—', '—']; if (v.code === 'nodata') ch = ['資料不足', '資料不足']; }
  $('auT').textContent = now ? '現在' : H ? H.t : '—';
  $('auK').textContent = now ? (S.data.ov ? 'OVATION · 預測至 ' + clock(L.utc(S.data.ov.raw['Forecast Time'])) : 'OVATION 模型') : kp === null ? '預報 Kp 暫缺' : '預報 Kp ' + kp.toFixed(1);
  $('auS').innerHTML = `<div class="e" style="color:${say[2]}">${now ? '現在 · Banff' : (early ? '下一晚' : '今晚') + (d ? ' · ' + d[1] + ' 月 ' + d[2] + ' 日' : '')}</div><h2>${E(say[0])}</h2><p>${say[1]}</p>`;
  $('auCam').textContent = ch[0]; $('auEye').textContent = ch[1];
  document.querySelectorAll('#auSeg button').forEach(b => { const on = b.dataset.w === S.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('auEarly').hidden = !early; $('auLine').hidden = now || !hs.length;
  if (!now && hs.length) {
    $('auBars').innerHTML = hs.map((x, i) => { const k = L.kpAt(S.data.kp, x.ms); return k === null ? '<i>–</i>' : `<i style="height:${Math.max(3, k * 6.8)}px;opacity:${i === S.hour ? 1 : .42};background:${k >= 5 ? '#ff8f70' : k >= 4 ? '#fbbf24' : '#5ef2a0'}"></i>`; }).join('');
    $('auCl').innerHTML = MODELS.map((m, j) => `<div class="au-row"><span>${m[1]}</span><div>${hs.map((x, i) => { const q = sel ? L.cloudsAt(sel, x.t)[j] : null; return `<i style="${shade(q)}">${q === null ? '–' : ''}</i>`; }).join('')}</div></div>`).join('');
    $('auR').max = hs.length - 1; $('auR').value = S.hour; $('auR').setAttribute('aria-valuetext', H ? H.t : '');
    $('auAx').innerHTML = [0, Math.floor((hs.length - 1) / 2), hs.length - 1].map(i => '<span>' + hs[i].t + '</span>').join('');
    const w = sel && sel.darkness_window, ups = sel && sel.moon && sel.moon.events || [], rise = ups.find(x => x.type === '月出');
    $('auInfo').textContent = (sel ? '雲量機位：' + String(sel.name_zh || sel.location_id).split(/[（(→]/)[0].trim() + '；越白越多雲。' : '') + (w && w.start ? '天文黑夜 ' + w.start + '–' + w.end + '。' : '') + (rise ? '月出 ' + rise.time + '。' : '');
  }
  let at = now ? hs.findIndex(x => x.ms <= Date.now() && Date.now() < x.ms + HOUR) : S.hour;
  $('auSpots').hidden = !locs.length || at < 0;
  if (locs.length && at >= 0) {
    const order = { clear: 0, split: 1, nodata: 2, cloudy: 3 }, mean = a => { const q = a.filter(x => x !== null); return q.length ? q.reduce((s, x) => s + x, 0) / q.length : 999; };
    const list = locs.map(l => ({ l, c: L.cloudsAt(l, hs[at].t) })).sort((a, b) => order[L.cloudState(a.c)] - order[L.cloudState(b.c)] || mean(a.c) - mean(b.c));
    $('auSH').innerHTML = '機位雲量 · ' + hs[at].t + ' <span class="au-dim">圓點越白越多雲</span>';
    $('auSL').innerHTML = (S.all ? list : list.slice(0, 5)).map(q => `<button type="button" class="au-spot${q.l.location_id === S.loc && !now ? ' on' : ''}" data-id="${E(q.l.location_id)}"><span><b>${name(q.l)}</b><br><span class="au-dim">${cloudZh(q.c)} · 北面遮擋未核實</span></span><span class="au-dots">${q.c.map((x, j) => `<i title="${MODELS[j][1]}" style="${shade(x)}">${x === null ? '–' : ''}</i>`).join('')}</span></button>`).join('');
    $('auMore').textContent = S.all ? '收起' : '顯示全部 ' + list.length + ' 個機位'; $('auMore').hidden = list.length <= 5;
  }
  const errs = []; if (S.err.kp) errs.push('Kp 預報'); if (now && S.err.ov) errs.push('OVATION'); if (S.fail) errs.push(S.fail);
  $('auErr').hidden = !errs.length; $('auErr').textContent = errs.length ? '暫時未能取得：' + errs.join('、') + '。' : '';
  paintSW(); draw();
}
function paintSW() {
  if (!S.swOpen) return;
  const t = Date.now(), k = S.data.kp1 && S.data.kp1[S.data.kp1.length - 1], m = L.latestActive(S.data.mag, 'bz_gsm'), w = L.latestActive(S.data.wind, 'proton_speed');
  const box = (key, row, f, label) => `<div><b>${row && num(row[f]) !== null ? row[f].toFixed(f === 'proton_speed' ? 0 : 1).replace('-', '−') : S.err[key] || (S.data[key] && !row) ? '未能取得' : '…'}</b><span>${label}${row ? '<br>' + clock(L.utc(row.time_tag)) + (L.stale(row.time_tag, t) ? ' 已過時' : '') : ''}</span></div>`;
  $('auNum').innerHTML = box('kp1', k, 'estimated_kp', 'Kp 估算') + box('mag', m, 'bz_gsm', 'Bz nT') + box('mag', m, 'bt', 'Bt nT') + box('wind', w, 'proton_speed', '風速 km/s');
}
function build() {
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
  S.view.innerHTML = `<div class="au-map"><canvas id="auC" role="img" aria-label="北美極光位置示意圖"></canvas><div class="au-clock"><b id="auT"></b><span id="auK"></span></div><div class="au-say" id="auS" aria-live="polite"></div></div>
<div class="au-two"><div><span>相機</span><b id="auCam">—</b></div><div><span>肉眼</span><b id="auEye">—</b></div></div>
<div class="au-seg" id="auSeg"><button type="button" data-w="now">現在</button><button type="button" data-w="night">今晚逐小時</button></div>
<div class="au-err" id="auErr" hidden></div><div class="au-err" id="auEarly" hidden>凌晨時段：機位雲量報告已轉到下一晚。要看此刻情況，請用「現在」，並自行確認天空。</div>
<div id="auLine" hidden><div class="au-row au-bars"><span>預報 Kp</span><div id="auBars"></div></div><div id="auCl"></div><input id="auR" type="range" min="0" value="0" step="1" aria-label="時間"><div class="au-ax" id="auAx"></div><div class="au-dim" id="auInfo"></div></div>
<div id="auSpots" hidden><h3 class="au-h" id="auSH"></h3><div id="auSL"></div><button type="button" class="au-more" id="auMore"></button></div>
<details class="au-sw" id="auSW"><summary>太空天氣數據</summary><div class="au-num" id="auNum"></div><div class="au-note">Bz 向南（負數）越強、越持久，極光越易增強。數據來自地球上游的太空船，通常約 30–60 分鐘後才影響地球。</div></details>
<div class="au-note">綠色＝可能在頭頂；紫色＝只在北方低空。「今晚」按該小時預報 Kp 繪製，屬示意；「現在」用 OVATION 模型。Kp 不等於當地可見度，模型亦不能預測短暫爆發（substorm）。相機／肉眼屬初步估計，未經實拍校準。<br>NOAA SWPC · Open-Meteo · AACGM-v2 磁緯 · Natural Earth</div>`;
  $('auSeg').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.mode = b.dataset.w; paint(); refresh(); };
  $('auR').oninput = e => { S.touched = true; S.hour = +e.target.value; paint(); };
  $('auSL').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.touched = true; S.loc = b.dataset.id; paint(); };
  $('auMore').onclick = () => { S.all = !S.all; paint(); };
  $('auSW').ontoggle = e => { S.swOpen = e.target.open; paint(); refresh(); };
  let lw = window.innerWidth; window.addEventListener('resize', () => { if (window.innerWidth !== lw) { lw = window.innerWidth; draw(); } });
  document.addEventListener('visibilitychange', () => { if (shown()) { paint(); refresh(); } });
  setInterval(() => { if (shown()) { refresh(true); } }, 5 * MIN);
  S.built = true;
}
async function show(view, version, getReport) {
  S.view = view; S.fail = ''; if (!S.built) build();
  if (!S.mode) S.mode = 'night';
  paint(); refresh();
  const jobs = [Promise.resolve().then(getReport).then(r => report(r, true)).catch(() => { S.fail = '機位報告'; })];
  if (!S.map) jobs.push(getJSON('aurora-map.json?v=' + encodeURIComponent(version)).then(m => { S.map = m; }).catch(() => { S.fail = '地圖檔案'; }));
  await Promise.all(jobs); paint();
}
function report(r, quiet) {
  if (!r || !r.night_date) return;
  if (S.report && S.report.night_date !== r.night_date) S.touched = false;
  S.report = r; S.off = L.offset(r); if (!quiet) paint();
}
S.off = null;
root.Aurora = { show, report, refresh: () => refresh(true) };
})(typeof window !== 'undefined' ? window : globalThis);
