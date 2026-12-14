# klook-mcp-relay

A single-endpoint relay for Klook's public MCP product search.

`POST /api/klook` with a JSON-RPC 2.0 body is forwarded to
`https://mcp.klook.com/v2/aiappsbff/public/openai/apps-mcp-server` and the upstream
answer (SSE or JSON) comes back unchanged, with the upstream status. `GET /api/klook`
reports health.

It is not a proxy to anywhere else: one fixed upstream, POST only, JSON-RPC bodies
only, an 8 KB cap and a small per-IP limit. Nothing about a caller is stored.

No API key is involved - Klook's MCP endpoint is public.
