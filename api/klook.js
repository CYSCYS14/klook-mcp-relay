/* Klook MCP relay.
 *
 * Why this exists: Klook's WAF answers 403 (its own HTML page) to every request that
 * leaves a Cloudflare Worker - measured on 15 Dec 2026 from the deployed
 * seoulshelf-tools / tripshelf Pages projects, /robots.txt on www.klook.com included,
 * with browser headers and every Accept/Origin variant alike. The same request from an
 * ordinary host answered 200. So the two planners ask this relay instead, and the relay
 * asks Klook from a host Klook does not block.
 *
 * It is deliberately not a general proxy: one fixed upstream, POST only, JSON-RPC
 * bodies only, 8 KB cap, a light per-IP limit. Nothing about a caller (IP, question)
 * is stored or logged.
 */

const UPSTREAM = 'https://mcp.klook.com/v2/aiappsbff/public/openai/apps-mcp-server';
const MAX_BODY = 8 * 1024;          // a TravelDiscover call is ~400 bytes
const UPSTREAM_MS = 8000;           // the planners give up after 4 s anyway
const ALLOWED_ORIGINS = [
  'https://seoulshelf-tools.pages.dev',
  'https://tripshelf.pages.dev'
];

/* Best effort only: a serverless instance keeps its own counter, so this is a speed
 * bump for a runaway caller, not a quota. */
const hits = new Map();
const WINDOW_MS = 60 * 1000;
const PER_WINDOW = 40;

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  if (hits.size > 2000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  }
  hits.set(ip, list);
  return list.length > PER_WINDOW;
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '');
  return fwd.split(',')[0].trim() || String(req.socket && req.socket.remoteAddress || 'unknown');
}

module.exports = async function handler(req, res) {
  const origin = String(req.headers.origin || '');
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
  }
  res.setHeader('cache-control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.status(204).end();
    return;
  }

  /* Health check: the planners' own diagnostics and a person wondering whether the
   * relay is up can read this without touching Klook. */
  if (req.method === 'GET') {
    res.status(200).json({ ok: true, relay: 'klook-mcp', upstream: UPSTREAM, ts: new Date().toISOString() });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method' });
    return;
  }

  if (limited(clientIp(req))) {
    res.status(429).json({ error: 'rate_limited' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
      res.status(413).json({ error: 'too_large' });
      return;
    }
  } else if (body && typeof body === 'object') {
    body = JSON.stringify(body);
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
      res.status(413).json({ error: 'too_large' });
      return;
    }
  } else {
    res.status(400).json({ error: 'bad_body' });
    return;
  }

  try {
    const parsed = JSON.parse(body);
    if (!parsed || parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string') {
      res.status(400).json({ error: 'bad_jsonrpc' });
      return;
    }
  } catch (e) {
    res.status(400).json({ error: 'bad_json' });
    return;
  }

  try {
    const up = await fetch(UPSTREAM, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body,
      signal: AbortSignal.timeout(UPSTREAM_MS)
    });
    const text = await up.text();
    res.status(up.status);
    res.setHeader('content-type', up.headers.get('content-type') || 'application/json; charset=utf-8');
    res.setHeader('x-klook-relay', '1');
    res.send(text);
  } catch (e) {
    /* The planners treat any non-200 as "no live results" and answer from their own
     * catalogue, so the relay reports the failure plainly and never pretends. */
    const msg = String((e && e.message) || e).slice(0, 120);
    res.status(502).json({ error: 'upstream', detail: msg });
  }
};

module.exports.config = { maxDuration: 10 };
