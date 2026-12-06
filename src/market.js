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
