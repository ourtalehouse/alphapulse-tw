const NAMES = {
  "0050": "元大台灣50",
  "0056": "元大高股息",
  "006208": "富邦台50",
  "00878": "國泰永續高股息",
  "00919": "群益台灣精選高息",
  "2303": "聯電",
  "2308": "台達電",
  "2317": "鴻海",
  "2330": "台積電",
  "2345": "智邦",
  "2376": "技嘉",
  "2382": "廣達",
  "2412": "中華電",
  "2454": "聯發科",
  "2603": "長榮",
  "2609": "陽明",
  "2615": "萬海",
  "2881": "富邦金",
  "2882": "國泰金",
  "2891": "中信金",
  "3034": "聯詠",
  "3231": "緯創",
  "3443": "創意",
  "3661": "世芯-KY",
  "3711": "日月光投控",
  "6669": "緯穎",
};

export const DEFAULT_SYMBOLS = ["2330", "2317", "2454", "2382", "2603", "0050"];

function taipeiNow(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour"), mm: get("minute") };
}

function ymd(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function expectedSessionDate(now = new Date()) {
  const t = taipeiNow(now);
  const cursor = new Date(Date.UTC(t.y, t.m - 1, t.d));
  const afterPublish = cursor.getUTCDay() >= 1 && cursor.getUTCDay() <= 5 && t.hh * 60 + t.mm >= 15 * 60 + 30;
  if (!afterPublish) cursor.setUTCDate(cursor.getUTCDate() - 1);
  while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) cursor.setUTCDate(cursor.getUTCDate() - 1);
  return ymd(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate());
}

function shiftDays(from, days) {
  const [y, m, d] = from.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function withIndicators(bars) {
  let prevK = 50;
  let prevD = 50;
  return bars.map((bar, i) => {
    const ma = (period) => {
      if (i < period - 1) return null;
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
      return sum / period;
    };
    const start = Math.max(0, i - 8);
    let high = -Infinity;
    let low = Infinity;
    for (let j = start; j <= i; j++) {
      high = Math.max(high, bars[j].high);
      low = Math.min(low, bars[j].low);
    }
    const rsv = high === low ? 50 : ((bar.close - low) / (high - low)) * 100;
    const k = (2 / 3) * prevK + (1 / 3) * rsv;
    const d = (2 / 3) * prevD + (1 / 3) * k;
    prevK = k;
    prevD = d;
    return { ...bar, ma5: ma(5), ma20: ma(20), ma60: ma(60), k, d };
  });
}

export function cleanSymbols(raw) {
  const symbols = [...new Set((raw || []).map((s) => String(s).trim().toUpperCase()))].filter((s) =>
    /^[0-9A-Z]{3,8}$/.test(s),
  );
  if (symbols.length < 1 || symbols.length > 8) throw new Error("一次請查 1 到 8 檔");
  return symbols;
}

async function finmind(dataset, id, start) {
  const url = new URL("https://api.finmindtrade.com/api/v4/data");
  url.searchParams.set("dataset", dataset);
  url.searchParams.set("data_id", id);
  url.searchParams.set("start_date", start);
  const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!resp.ok) throw new Error(`FinMind HTTP ${resp.status}`);
  const json = await resp.json();
  if (json.status !== 200 || !Array.isArray(json.data)) throw new Error(json.msg || "FinMind 沒有回傳資料");
  return json.data;
}

function merge(prices, chips) {
  const byDate = new Map();
  for (const p of prices) {
    if (!p.date || !(p.close > 0)) continue;
    byDate.set(p.date, {
      date: p.date,
      open: Number(p.open),
      high: Number(p.max),
      low: Number(p.min),
      close: Number(p.close),
      volume: Math.round(Number(p.Trading_Volume) / 1000),
      foreignNet: 0,
      trustNet: 0,
      dealerNet: 0,
    });
  }
  for (const c of chips) {
    const bar = byDate.get(c.date);
    if (!bar) continue;
    const net = (Number(c.buy) - Number(c.sell)) / 1000;
    if (c.name === "Foreign_Investor" || c.name === "Foreign_Dealer_Self") bar.foreignNet += net;
    else if (c.name === "Investment_Trust") bar.trustNet += net;
    else if (c.name === "Dealer_self" || c.name === "Dealer_Hedging") bar.dealerNet += net;
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-160);
}

async function loadSymbol(code, start) {
  try {
    const [prices, chips] = await Promise.all([
      finmind("TaiwanStockPrice", code, start),
      finmind("TaiwanStockInstitutionalInvestorsBuySell", code, start).catch(() => []),
    ]);
    const bars = withIndicators(merge(prices, chips));
    if (bars.length < 2) return { code, name: NAMES[code] ?? code, bars, error: "這段期間沒有足夠的日 K" };
    return { code, name: NAMES[code] ?? code, bars };
  } catch (err) {
    return { code, name: NAMES[code] ?? code, bars: [], error: err instanceof Error ? err.message : "讀取失敗" };
  }
}

export async function getMarket(symbols) {
  const now = new Date();
  const expectedSession = expectedSessionDate(now);
  const start = shiftDays(expectedSession, -240);
  const stocks = await Promise.all(symbols.map((code) => loadSymbol(code, start)));
  const dated = stocks.flatMap((s) => (s.bars.length ? [s.bars.at(-1).date] : []));
  const newest = dated.sort().at(-1) ?? "";
  const ok = dated.length > 0;
  return {
    ok,
    newest,
    expectedSession,
    fetchedAt: now.toISOString(),
    source: "FinMind 日K（TaiwanStockPrice）與三大法人",
    message: ok
      ? newest >= expectedSession
        ? `資料到 ${newest}，與最近交易日一致。`
        : `FinMind 尚未公布 ${expectedSession}，先顯示 ${newest}。`
      : "FinMind 目前沒有回傳任何報價。稍後再按更新。",
    stocks,
  };
}


const PAGE = "<!doctype html>\n<html lang=\"zh-Hant\">\n<head>\n  <meta charset=\"utf-8\" />\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n  <meta name=\"theme-color\" content=\"#0c1218\" />\n  <title>AlphaPulse TW</title>\n  <link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Noto+Sans+TC:wght@400;500;600&display=swap\" />\n  <style>\n    :root { --ink:#0c1218; --panel:#141c26; --panel2:#1b2633; --line:#2c3b4c; --fg:#e7eef6; --muted:#8ea0b5; --accent:#4c8dff; --up:#ef4b4b; --down:#1fa971; }\n    html[data-tape=\"intl\"] { --up:#1fa971; --down:#ef4b4b; }\n    * { box-sizing: border-box; }\n    body { margin:0; background:var(--ink); color:var(--fg); font-family:\"Noto Sans TC\",sans-serif; }\n    button, input, select { font: inherit; color: inherit; }\n    button { cursor: pointer; }\n    header { position: sticky; top: 0; z-index: 2; display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:12px 16px; border-bottom:1px solid var(--line); background:rgba(12,18,24,.95); }\n    h1 { font-size:14px; margin:0; }\n    .sub { color:var(--muted); font-size:12px; }\n    .mark { width:32px; height:32px; border-radius:8px; background:var(--accent); color:var(--ink); display:grid; place-items:center; font-family:\"IBM Plex Mono\",monospace; font-weight:600; }\n    main { max-width:960px; margin:0 auto; padding:16px; display:flex; flex-direction:column; gap:12px; }\n    .card { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:14px; }\n    .row { display:flex; gap:8px; }\n    input, select { height:44px; border-radius:8px; border:1px solid var(--line); background:var(--panel); padding:0 12px; }\n    input { flex:1; min-width:0; }\n    button.primary { height:44px; border:0; border-radius:8px; background:var(--accent); color:var(--ink); padding:0 12px; }\n    button.ghost { height:44px; border-radius:8px; border:1px solid var(--line); background:var(--panel); padding:0 12px; }\n    .grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }\n    @media (min-width:900px) { .grid { grid-template-columns:1fr 1fr 1fr; } }\n    .stock { text-align:left; width:100%; background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:12px; }\n    .stock.on { border-color:var(--accent); background:var(--panel2); }\n    .code { color:var(--accent); font-family:\"IBM Plex Mono\",monospace; font-size:12px; }\n    .px { font-family:\"IBM Plex Mono\",monospace; font-size:22px; font-weight:600; margin-top:8px; }\n    .up { color:var(--up); } .down { color:var(--down); }\n    .muted { color:var(--muted); font-size:12px; }\n    .tabs { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; margin-top:12px; }\n    .tabs button.on { background:var(--accent); color:var(--ink); border-color:transparent; }\n    .chartbox { position: relative; }\n    .tip { position: absolute; left: 8px; top: 8px; z-index: 2; max-width: 240px; background: rgba(20,28,38,.94); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; font-family: \"IBM Plex Mono\", monospace; font-size: 11px; line-height: 1.45; pointer-events: none; }\n    table { width:100%; border-collapse:collapse; font-size:12px; font-family:\"IBM Plex Mono\",monospace; }\n    td { padding:4px 0; border-bottom:1px solid var(--line); }\n  </style>\n</head>\n<body>\n  <header>\n    <div class=\"mark\">α</div>\n    <div style=\"margin-right:auto\">\n      <h1>AlphaPulse TW</h1>\n      <div class=\"sub\">真實日 K · 每天對齊</div>\n    </div>\n    <button class=\"ghost\" id=\"tape\" type=\"button\">台股紅漲</button>\n    <button class=\"primary\" id=\"reload\" type=\"button\">更新</button>\n  </header>\n  <main>\n    <section class=\"card\" id=\"status\">載入 FinMind…</section>\n    <form class=\"row\" id=\"add\">\n      <input id=\"draft\" placeholder=\"加入股號，例如 2881\" autocapitalize=\"characters\" />\n      <button class=\"ghost\" type=\"submit\">加入</button>\n    </form>\n    <div class=\"grid\" id=\"list\"></div>\n    <section class=\"card\" id=\"detail\"></section>\n  </main>\n  <script>\n    const KEY = \"alphapulse.watchlist\";\n    const DEFAULTS = [\"2330\",\"2317\",\"2454\",\"2382\",\"2603\",\"0050\"];\n    let symbols = JSON.parse(localStorage.getItem(KEY) || \"null\") || DEFAULTS;\n    let tape = localStorage.getItem(\"alphapulse.tape\") === \"intl\" ? \"intl\" : \"tw\";\n    let payload = null;\n    let selected = symbols[0];\n    let tab = \"chart\";\n    document.documentElement.dataset.tape = tape;\n\n    const money = (n) => n.toLocaleString(\"zh-TW\", { maximumFractionDigits: n >= 1000 ? 1 : 2, minimumFractionDigits: n >= 1000 ? 0 : 2 });\n    const signed = (n, d=2) => (n > 0 ? \"+\" : \"\") + n.toLocaleString(\"zh-TW\", { minimumFractionDigits: d, maximumFractionDigits: d });\n\n    async function load(force) {\n      document.getElementById(\"reload\").disabled = true;\n      try {\n        const q = new URLSearchParams({ symbols: symbols.join(\",\"), force: force ? \"1\" : \"0\" });\n        const res = await fetch(\"/api/market?\" + q);\n        payload = await res.json();\n        if (!payload.stocks?.some((s) => s.code === selected && s.bars?.length)) {\n          selected = payload.stocks?.find((s) => s.bars?.length > 1)?.code || selected;\n        }\n        render();\n      } catch (err) {\n        document.getElementById(\"status\").textContent = \"連線失敗，請再按更新。\";\n      } finally {\n        document.getElementById(\"reload\").disabled = false;\n      }\n    }\n\n    function render() {\n      const synced = payload?.ok && payload.newest >= payload.expectedSession;\n      document.getElementById(\"status\").innerHTML = `<div>${payload?.message || \"\"}</div><p class=\"muted\">${synced ? \"最近一個交易日已經到齊。\" : \"新交易日公布後，這頁開著會再抓。\"}來源是 ${payload?.source || \"FinMind\"}，不是逐筆。完全關掉時不會在背景更新。</p>`;\n      document.getElementById(\"tape\").textContent = tape === \"tw\" ? \"台股紅漲\" : \"國際綠漲\";\n      document.getElementById(\"list\").innerHTML = (payload?.stocks || []).map((s) => {\n        const a = s.bars?.at(-1), b = s.bars?.at(-2);\n        const chg = a && b ? a.close - b.close : 0;\n        return `<button class=\"stock ${s.code === selected ? \"on\" : \"\"}\" data-code=\"${s.code}\">\n          <div style=\"display:flex;justify-content:space-between\"><span class=\"code\">${s.code}</span><span>${s.name}</span></div>\n          ${a ? `<div class=\"px ${chg >= 0 ? \"up\" : \"down\"}\">${money(a.close)}</div><div class=\"muted\"><span class=\"${chg >= 0 ? \"up\" : \"down\"}\">${signed(chg)}（${signed(chg / b.close * 100)}%）</span> ${a.date.slice(5)}</div>` : `<div class=\"muted\">${s.error || \"沒有資料\"}</div>`}\n        </button>`;\n      }).join(\"\");\n      document.querySelectorAll(\".stock\").forEach((el) => el.onclick = () => { selected = el.dataset.code; render(); });\n      const st = payload?.stocks?.find((s) => s.code === selected);\n      const last = st?.bars?.at(-1), prev = st?.bars?.at(-2);\n      const detail = document.getElementById(\"detail\");\n      if (!st || !last || !prev) { detail.innerHTML = \"\"; return; }\n      const chg = last.close - prev.close;\n      const foreign5 = st.bars.slice(-5).reduce((sum, b) => sum + b.foreignNet, 0);\n      detail.innerHTML = `\n        <div style=\"display:flex;justify-content:space-between;align-items:end;gap:12px\">\n          <div><div class=\"code\">${st.code}</div><h2 style=\"margin:0\">${st.name}</h2></div>\n          <div style=\"text-align:right\"><div class=\"px ${chg>=0?\"up\":\"down\"}\">${money(last.close)}</div><div class=\"${chg>=0?\"up\":\"down\"}\">${signed(chg)}　${signed(chg/prev.close*100)}%</div></div>\n        </div>\n        <div class=\"grid\" style=\"margin-top:12px\">\n          <div class=\"card\"><div class=\"muted\">成交量</div><div>${last.volume.toLocaleString(\"zh-TW\")} 張</div></div>\n          <div class=\"card\"><div class=\"muted\">外資 5 日</div><div class=\"${foreign5>=0?\"up\":\"down\"}\">${signed(foreign5,0)} 張</div></div>\n          <div class=\"card\"><div class=\"muted\">KD</div><div>${last.k.toFixed(0)} / ${last.d.toFixed(0)}</div></div>\n        </div>\n        <div class=\"tabs\">\n          <button class=\"ghost ${tab===\"chart\"?\"on\":\"\"}\" data-tab=\"chart\">走勢</button>\n          <button class=\"ghost ${tab===\"chip\"?\"on\":\"\"}\" data-tab=\"chip\">籌碼</button>\n          <button class=\"ghost ${tab===\"test\"?\"on\":\"\"}\" data-tab=\"test\">回測</button>\n        </div>\n        <div id=\"panel\" style=\"margin-top:12px\"></div>`;\n      detail.querySelectorAll(\"[data-tab]\").forEach((b) => b.onclick = () => { tab = b.dataset.tab; render(); });\n      const panel = document.getElementById(\"panel\");\n      if (tab === \"chart\") { panel.innerHTML = chart(st.bars); bindChart(); }\n      if (tab === \"chip\") panel.innerHTML = chips(st.bars);\n      if (tab === \"test\") panel.innerHTML = backtest(st.bars);\n    }\n\n    function chart(bars) {\n      const view = bars.slice(-90);\n      const W = 800, H = 360, L = 8, R = 62, T = 18, PH = 218, VT = 252, VH = 96;\n      let min = Infinity, max = -Infinity;\n      view.forEach((b) => {\n        min = Math.min(min, b.low, b.ma20 ?? b.low, b.ma60 ?? b.low);\n        max = Math.max(max, b.high, b.ma20 ?? b.high, b.ma60 ?? b.high);\n      });\n      const span = (max - min) || 1;\n      min -= span * 0.04;\n      max += span * 0.04;\n      const slot = (W - L - R) / view.length;\n      const y = (p) => T + ((max - p) / (max - min)) * PH;\n      const maxVol = Math.max(...view.map((b) => b.volume), 1);\n      const ticks = [0, 1, 2, 3].map((i) => {\n        const p = max - ((max - min) * i) / 3;\n        const yy = y(p);\n        return `<line x1=\"${L}\" x2=\"${W - R}\" y1=\"${yy}\" y2=\"${yy}\" stroke=\"var(--line)\"/><text x=\"${W - R + 6}\" y=\"${yy + 4}\" fill=\"var(--muted)\" font-size=\"12\" font-family=\"IBM Plex Mono, monospace\">${money(p)}</text>`;\n      }).join(\"\");\n      const line = (key) => {\n        let d = \"\";\n        view.forEach((b, i) => {\n          const v = b[key];\n          if (v == null) return;\n          const x = L + slot * i + slot / 2;\n          d += `${d ? \"L\" : \"M\"}${x.toFixed(1)},${y(v).toFixed(1)}`;\n        });\n        return d;\n      };\n      const bodies = view.map((b, i) => {\n        const x = L + slot * i + slot / 2;\n        const color = b.close >= b.open ? \"var(--up)\" : \"var(--down)\";\n        const top = y(Math.max(b.open, b.close));\n        const bot = y(Math.min(b.open, b.close));\n        const w = Math.max(2, slot * 0.64);\n        const volH = (b.volume / maxVol) * (VH - 4);\n        return `<line x1=\"${x}\" x2=\"${x}\" y1=\"${y(b.high)}\" y2=\"${y(b.low)}\" stroke=\"${color}\"/><rect x=\"${x - w / 2}\" y=\"${top}\" width=\"${w}\" height=\"${Math.max(1, bot - top)}\" fill=\"${color}\"/><rect x=\"${L + slot * i + slot * 0.18}\" y=\"${VT + VH - volH}\" width=\"${w}\" height=\"${volH}\" fill=\"${color}\" opacity=\"0.75\"/>`;\n      }).join(\"\");\n      const marked = signals(bars).filter((s) => view.some((b) => b.date === s.date));\n      const tags = marked.map((s) => {\n        const i = view.findIndex((b) => b.date === s.date);\n        const b = view[i];\n        const x = L + slot * i + slot / 2;\n        const buy = s.side === \"B\";\n        const yy = buy ? Math.min(VT - 6, y(b.low) + 14) : Math.max(T + 2, y(b.high) - 4);\n        return `<text x=\"${x}\" y=\"${yy}\" text-anchor=\"middle\" fill=\"${buy ? \"var(--up)\" : \"var(--down)\"}\" font-size=\"13\" font-family=\"IBM Plex Mono, monospace\" font-weight=\"700\">${s.side}</text>`;\n      }).join(\"\");\n      const last = view.at(-1);\n      const latest = signals(bars).at(-1);\n      const kdH = 132, kdTop = 8, kdBot = 16;\n      const yk = (v) => kdTop + ((100 - v) / 100) * (kdH - kdTop - kdBot);\n      const kdLine = (key) => {\n        let d = \"\";\n        view.forEach((b, i) => {\n          const x = L + slot * i + slot / 2;\n          d += `${d ? \"L\" : \"M\"}${x.toFixed(1)},${yk(b[key]).toFixed(1)}`;\n        });\n        return d;\n      };\n      const crosses = view.flatMap((b, i) => {\n        const prev = bars[bars.indexOf(b) - 1];\n        if (!prev || !(prev.k <= prev.d && b.k > b.d)) return [];\n        const x = L + slot * i + slot / 2;\n        return `<circle cx=\"${x}\" cy=\"${yk(b.k)}\" r=\"3.5\" fill=\"#e6b325\"/>`;\n      }).join(\"\");\n      const levels = [20, 50, 80].map((level) => `<line x1=\"${L}\" x2=\"${W - R}\" y1=\"${yk(level)}\" y2=\"${yk(level)}\" stroke=\"var(--line)\" ${level === 50 ? \"\" : 'stroke-dasharray=\"4 3\"'} /><text x=\"${W - R + 8}\" y=\"${yk(level) + 4}\" fill=\"var(--muted)\" font-size=\"11\" font-family=\"IBM Plex Mono, monospace\">${level}</text>`).join(\"\");\n      chartView = view;\n      chartGeom = { W, H, L, R, T, PH, slot, min, max, y };\n      return `<div class=\"muted\">${last.date}　開 ${money(last.open)}　高 ${money(last.high)}　低 ${money(last.low)}　收 ${money(last.close)}　量 ${last.volume.toLocaleString(\"zh-TW\")} 張</div>\n        <div class=\"muted\"><span style=\"color:var(--accent)\">MA5</span>　MA20　MA60　<span class=\"up\">B 買</span>　<span class=\"down\">S 賣</span>　${latest ? `最近 ${latest.date.slice(5)} ${latest.side}` : \"這段沒有訊號\"}</div>\n        <div class=\"chartbox\">\n          <div id=\"tip\" class=\"tip\" hidden></div>\n          <svg id=\"px\" viewBox=\"0 0 ${W} ${H}\" role=\"img\" aria-label=\"日K與十字游標\" style=\"touch-action:none\">${ticks}${bodies}<path d=\"${line(\"ma60\")}\" fill=\"none\" stroke=\"var(--muted)\" stroke-width=\"1.2\"/><path d=\"${line(\"ma20\")}\" fill=\"none\" stroke=\"var(--fg)\" stroke-width=\"1.2\"/><path d=\"${line(\"ma5\")}\" fill=\"none\" stroke=\"var(--accent)\" stroke-width=\"1.6\"/>${tags}\n            <g id=\"cross\" style=\"display:none\">\n              <line id=\"vx\" y1=\"${T}\" y2=\"${VT + VH}\" stroke=\"var(--muted)\" stroke-dasharray=\"3 3\"/>\n              <line id=\"hy\" x1=\"${L}\" x2=\"${W - R}\" stroke=\"var(--muted)\" stroke-dasharray=\"3 3\"/>\n              <rect id=\"badge\" x=\"${W - R + 4}\" width=\"54\" height=\"16\" rx=\"3\" fill=\"var(--accent)\"/>\n              <text id=\"badge-t\" x=\"${W - R + 8}\" fill=\"var(--ink)\" font-size=\"11\" font-family=\"IBM Plex Mono, monospace\"></text>\n            </g>\n          </svg>\n        </div>\n        <div class=\"muted\" id=\"kdhead\" style=\"margin-top:8px\">KD 隨機指標 (9,3,3)　<span style=\"color:#e6b325\">K ${last.k.toFixed(1)}</span>　<span style=\"color:#3ec6e0\">D ${last.d.toFixed(1)}</span>　<span class=\"${last.k >= last.d ? \"up\" : \"down\"}\">${last.k >= last.d ? \"多頭排列（K > D）\" : \"空頭排列（K < D）\"}</span>　80 超買 / 20 超賣　黃點是黃金交叉</div>\n        <svg viewBox=\"0 0 ${W} ${kdH}\" role=\"img\" aria-label=\"KD 隨機指標\">${levels}<path d=\"${kdLine(\"d\")}\" fill=\"none\" stroke=\"#3ec6e0\" stroke-width=\"1.4\"/><path d=\"${kdLine(\"k\")}\" fill=\"none\" stroke=\"#e6b325\" stroke-width=\"1.6\"/>${crosses}<line id=\"kdx\" y1=\"${kdTop}\" y2=\"${kdH - kdBot}\" stroke=\"var(--muted)\" stroke-dasharray=\"3 3\" style=\"display:none\"/></svg>\n        <p class=\"muted\">在圖上滑動可看日期、價格和 KD。B：站上 20 日線、法人買、K 大於 D。S：停利 12%、停損 6%，或 5 日線跌破 20 日線。不是投資建議。</p>`;\n    }\n\n    let chartView = null;\n    let chartGeom = null;\n\n    function bindChart() {\n      const svg = document.getElementById(\"px\");\n      const tip = document.getElementById(\"tip\");\n      const cross = document.getElementById(\"cross\");\n      const kdx = document.getElementById(\"kdx\");\n      if (!svg || !chartView || !chartGeom) return;\n      const g = chartGeom;\n      const hide = () => {\n        cross.style.display = \"none\";\n        tip.hidden = true;\n        if (kdx) kdx.style.display = \"none\";\n      };\n      const move = (ev) => {\n        const point = ev.clientX == null ? ev.touches?.[0] : ev;\n        if (!point) return;\n        const rect = svg.getBoundingClientRect();\n        const x = ((point.clientX - rect.left) / rect.width) * g.W;\n        const y = ((point.clientY - rect.top) / rect.height) * g.H;\n        const i = Math.floor((x - g.L) / g.slot);\n        if (i < 0 || i >= chartView.length) return hide();\n        const b = chartView[i];\n        const prev = chartView[i - 1];\n        const yClamped = Math.min(Math.max(y, g.T), g.T + g.PH);\n        const price = g.max - ((yClamped - g.T) / g.PH) * (g.max - g.min);\n        const cx = g.L + g.slot * i + g.slot / 2;\n        const hy = g.y(price);\n        cross.style.display = \"\";\n        document.getElementById(\"vx\").setAttribute(\"x1\", cx);\n        document.getElementById(\"vx\").setAttribute(\"x2\", cx);\n        document.getElementById(\"hy\").setAttribute(\"y1\", hy);\n        document.getElementById(\"hy\").setAttribute(\"y2\", hy);\n        document.getElementById(\"badge\").setAttribute(\"y\", hy - 8);\n        const label = document.getElementById(\"badge-t\");\n        label.setAttribute(\"y\", hy + 4);\n        label.textContent = money(price);\n        tip.hidden = false;\n        tip.innerHTML = `${b.date}${prev ? `　${signed(b.close - prev.close)}` : \"\"}<br>收 ${money(b.close)}　游標 ${money(price)}<br>開 ${money(b.open)}　高 ${money(b.high)}　低 ${money(b.low)}<br>量 ${b.volume.toLocaleString(\"zh-TW\")} 張<br>K ${b.k.toFixed(1)}　D ${b.d.toFixed(1)}`;\n        if (kdx) {\n          const kx = g.L + g.slot * i + g.slot / 2;\n          kdx.setAttribute(\"x1\", kx);\n          kdx.setAttribute(\"x2\", kx);\n          kdx.style.display = \"\";\n        }\n      };\n      svg.addEventListener(\"pointermove\", move);\n      svg.addEventListener(\"pointerdown\", move);\n      svg.addEventListener(\"pointerleave\", hide);\n    }\n\n    function signals(bars) {\n      const out = [];\n      let held = false, entry = 0, entryI = -1;\n      for (let i = 0; i < bars.length; i++) {\n        const b = bars[i], prev = bars[i - 1];\n        if (held && i > entryI) {\n          const ret = (b.close - entry) / entry;\n          const dead = prev?.ma5 != null && prev.ma20 != null && b.ma5 != null && b.ma20 != null && prev.ma5 >= prev.ma20 && b.ma5 < b.ma20;\n          if (ret >= 0.12 || ret <= -0.06 || dead) { out.push({ date: b.date, side: \"S\" }); held = false; }\n        }\n        if (!held && i >= 20 && b.ma20 != null && b.close > b.ma20 && (b.foreignNet > 0 || b.trustNet > 0) && b.k > b.d) {\n          out.push({ date: b.date, side: \"B\" });\n          held = true;\n          entry = b.close;\n          entryI = i;\n        }\n      }\n      return out;\n    }\n\n    function chips(bars) {\n      const rows = bars.slice(-12);\n      return `<table>${rows.map((b) => `<tr><td>${b.date.slice(5)}</td><td class=\"${b.foreignNet>=0?\"up\":\"down\"}\">外資 ${signed(b.foreignNet,0)}</td><td class=\"${b.trustNet>=0?\"up\":\"down\"}\">投信 ${signed(b.trustNet,0)}</td><td class=\"${b.dealerNet>=0?\"up\":\"down\"}\">自營 ${signed(b.dealerNet,0)}</td></tr>`).join(\"\")}</table>`;\n    }\n\n    function backtest(bars) {\n      let cash = 1_000_000, shares = 0, entry = 0, entryI = -1, trades = [], peak = cash, mdd = 0;\n      const ma = (i, p) => { if (i < p - 1) return null; let s = 0; for (let j = i - p + 1; j <= i; j++) s += bars[j].close; return s / p; };\n      for (let i = 0; i < bars.length; i++) {\n        const b = bars[i], s = ma(i, 5), l = ma(i, 20), ps = i ? ma(i - 1, 5) : null, pl = i ? ma(i - 1, 20) : null;\n        if (shares && i > entryI) {\n          const ret = (b.close - entry) / entry;\n          const dead = ps != null && pl != null && s != null && l != null && ps >= pl && s < l;\n          if (ret >= .12 || ret <= -.06 || dead || i === bars.length - 1) { cash += shares * b.close * (1 - .001425 - .003); trades.push(ret); shares = 0; }\n        }\n        if (!shares && i >= 20 && i < bars.length - 2 && l && b.close > l && (b.foreignNet > 0 || b.trustNet > 0) && b.k > b.d) {\n          const afford = Math.floor(cash / (b.close * 1.001425));\n          const lot = afford >= 1000 ? Math.floor(afford / 1000) * 1000 : afford;\n          if (lot >= 1) { cash -= lot * b.close * 1.001425; shares = lot; entry = b.close; entryI = i; }\n        }\n        const mark = cash + shares * b.close; peak = Math.max(peak, mark); mdd = Math.min(mdd, (mark - peak) / peak);\n      }\n      const end = cash + shares * bars.at(-1).close;\n      const ret = (end - 1_000_000) / 1_000_000 * 100;\n      const hold = (bars.at(-1).close - bars[0].close) / bars[0].close * 100;\n      const wins = trades.filter((t) => t > 0).length;\n      return `<div class=\"grid\">\n        <div class=\"card\"><div class=\"muted\">策略報酬</div><div class=\"${ret>=0?\"up\":\"down\"}\">${signed(ret,1)}%</div></div>\n        <div class=\"card\"><div class=\"muted\">買進持有</div><div class=\"${hold>=0?\"up\":\"down\"}\">${signed(hold,1)}%</div></div>\n        <div class=\"card\"><div class=\"muted\">勝率</div><div>${trades.length ? Math.round(wins / trades.length * 100) : 0}%　${trades.length} 筆</div></div>\n        <div class=\"card\"><div class=\"muted\">最大回撤</div><div class=\"down\">${(mdd*100).toFixed(1)}%</div></div>\n      </div><p class=\"muted\">條件是站上 20 日線且法人買、K 大於 D。停利 12%、停損 6%。高價股買不起一張時用零股。這不是獲利保證。</p>`;\n    }\n\n    document.getElementById(\"tape\").onclick = () => {\n      tape = tape === \"tw\" ? \"intl\" : \"tw\";\n      localStorage.setItem(\"alphapulse.tape\", tape);\n      document.documentElement.dataset.tape = tape;\n      render();\n    };\n    document.getElementById(\"reload\").onclick = () => load(true);\n    document.getElementById(\"add\").onsubmit = (e) => {\n      e.preventDefault();\n      const code = document.getElementById(\"draft\").value.trim().toUpperCase();\n      document.getElementById(\"draft\").value = \"\";\n      if (!/^[0-9A-Z]{3,8}$/.test(code) || symbols.includes(code) || symbols.length >= 8) return;\n      symbols = [...symbols, code];\n      localStorage.setItem(KEY, JSON.stringify(symbols));\n      selected = code;\n      load(true);\n    };\n    setInterval(() => {\n      if (document.visibilityState === \"hidden\" || !payload) return;\n      const hour = new Intl.DateTimeFormat(\"en-US\", { timeZone: \"Asia/Taipei\", hour: \"2-digit\", hourCycle: \"h23\" }).format(new Date());\n      if (payload.newest < payload.expectedSession && Date.now() - Date.parse(payload.fetchedAt) > 10 * 60 * 1000) load(false);\n      if (+hour >= 16 && payload.newest < new Date().toLocaleDateString(\"en-CA\", { timeZone: \"Asia/Taipei\" })) load(false);\n    }, 60_000);\n    document.addEventListener(\"visibilitychange\", () => { if (document.visibilityState === \"visible\") load(false); });\n    load(false);\n  </script>\n</body>\n</html>\n";
const CACHE_TTL = 6 * 60 * 60;
function cacheRequest(symbols) { return new Request("https://alphapulse.internal/market?symbols=" + symbols.join(",")); }
async function readCache(symbols) { const hit = await caches.default.match(cacheRequest(symbols)); if (!hit) return null; return hit.json(); }
async function writeCache(symbols, payload) {
  await caches.default.put(cacheRequest(symbols), new Response(JSON.stringify(payload), { headers: { "content-type": "application/json", "cache-control": "public, max-age=" + CACHE_TTL } }));
}
async function load(symbols, force) {
  if (!force) {
    const cached = await readCache(symbols);
    if (cached?.ok && cached.newest >= cached.expectedSession) return cached;
    if (cached?.ok && Date.now() - Date.parse(cached.fetchedAt) < 10 * 60 * 1000) return cached;
  }
  const payload = await getMarket(symbols);
  if (payload.ok) await writeCache(symbols, payload);
  return payload;
}
export default {
  async scheduled(_event, _env, ctx) { ctx.waitUntil(load(DEFAULT_SYMBOLS, true)); },
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/market") {
      try {
        const symbols = cleanSymbols((url.searchParams.get("symbols") || "").split(",").filter(Boolean).length ? url.searchParams.get("symbols").split(",") : DEFAULT_SYMBOLS);
        const payload = await load(symbols, url.searchParams.get("force") === "1");
        return Response.json(payload, { headers: { "cache-control": "public, max-age=60" } });
      } catch (err) {
        return Response.json({ ok: false, message: err instanceof Error ? err.message : "讀取失敗", stocks: [] }, { status: 400 });
      }
    }
    if (url.pathname !== "/" && url.pathname !== "/index.html") return new Response("找不到", { status: 404 });
    return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
  },
};
