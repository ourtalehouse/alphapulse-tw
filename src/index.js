import { DEFAULT_SYMBOLS, cleanSymbols, getMarket } from "./market.js";

const CACHE_TTL = 6 * 60 * 60;

function cacheRequest(symbols) {
  return new Request(`https://alphapulse.internal/market?symbols=${symbols.join(",")}`);
}

async function readCache(symbols) {
  const hit = await caches.default.match(cacheRequest(symbols));
  if (!hit) return null;
  return hit.json();
}

async function writeCache(symbols, payload) {
  await caches.default.put(
    cacheRequest(symbols),
    new Response(JSON.stringify(payload), {
      headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_TTL}` },
    }),
  );
}

async function load(symbols, force) {
  if (!force) {
    const cached = await readCache(symbols);
    if (cached?.ok && cached.newest >= cached.expectedSession) return cached;
    if (cached?.ok) {
      const age = Date.now() - Date.parse(cached.fetchedAt);
      if (age < 10 * 60 * 1000) return cached;
    }
  }
  const payload = await getMarket(symbols);
  if (payload.ok) await writeCache(symbols, payload);
  return payload;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(load(DEFAULT_SYMBOLS, true));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/market") {
      try {
        const symbols = cleanSymbols(url.searchParams.get("symbols")?.split(",") || DEFAULT_SYMBOLS);
        const force = url.searchParams.get("force") === "1";
        const payload = await load(symbols, force);
        return Response.json(payload, {
          headers: { "cache-control": "public, max-age=60" },
        });
      } catch (err) {
        return Response.json({ ok: false, message: err instanceof Error ? err.message : "讀取失敗", stocks: [] }, { status: 400 });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
