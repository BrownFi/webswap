// Cloudflare Pages Function: same-origin proxy for GigaDex's pool list (GIGA APR).
//
// 2026-12-23: edge.gigadex.fi answers with no `Access-Control-Allow-Origin` and
// `Cross-Origin-Resource-Policy: same-origin`, so the browser blocks the direct
// fetch from app.brownfi.io and the GIGA APR badge on Robinhood pools disappears.
// The browser now calls /gigadex/* on our own origin and this Function fetches
// GigaDex server-side, where CORS does not apply.
//
// Read-only and narrow: GET of /v1/global/pools only, so this cannot be used as an
// open proxy. GigaDex's own status (e.g. 503 GLOBAL_DATA_UNAVAILABLE) passes through.
// Mirrors: vercel.json rewrite (Vercel tier) + vite.config server.proxy (local dev).
const TARGET = 'https://edge.gigadex.fi'
const ALLOWED_PATH = '/v1/global/pools'

export async function onRequest(context) {
  const { request } = context
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 })
  }
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/gigadex/, '')
  if (path !== ALLOWED_PATH) return new Response('Not found', { status: 404 })

  const upstream = await fetch(TARGET + path + url.search, {
    headers: { 'user-agent': 'BrownFi-Webswap (+https://brownfi.io)', accept: 'application/json' },
  })
  const body = await upstream.text()
  return new Response(body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      // APR moves slowly; a short edge cache spares GigaDex one request per page view.
      'cache-control': upstream.ok ? 'public, max-age=60' : 'no-store',
    },
  })
}
