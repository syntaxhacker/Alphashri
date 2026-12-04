# Fyers refresh-token storage and automatic access-token refresh

## Environment

- `FYERS_CLIENT_ID` / `FYERS_SECRET_ID` — Fyers app credentials.
- `FYERS_PIN` — the user's Fyers PIN (required for refresh). Set in `.env`
  (gitignored, mode 600). Never logged.

## How it works

- Fyers access tokens expire daily at 06:00 IST.
- A refresh token (~15 days) is obtained once during the OAuth callback
  (`/api/brokers/fyers/callback`) and stored in `broker_connections.refresh_token`
  with `refresh_token_timestamp`.
- `api.fyers_refresh.ensure_fyers_access_token()` returns a valid access token and
  refreshes it only when the current access token is expired/absent and a (still
  valid) refresh token exists. Concurrent calls are serialized by a lock.
- A background task (started in the API lifespan, skipped in `CI_MODE`) runs every
  5 minutes and calls `ensure_fyers_access_token()`; it does not refresh on every
  poll after a successful refresh (the access token then stays valid until the
  next 06:00 IST).
- `POST /api/brokers/fyers/refresh` triggers a refresh on demand and returns
  success/expiry without exposing tokens.

## 15-day limit

- Refresh tokens are not auto-renewed. After ~15 days from
  `refresh_token_timestamp`, `refresh_available` becomes false and `reauth_required`
  becomes true; a full OAuth login is the only reset.

## Status

`GET /api/brokers/status?broker=fyers` reports `refresh_available`,
`refresh_expires_at` (~15 days from the refresh timestamp) plus the existing
`connected`/`expires_at`/`expires_in_hours` fields. No tokens are returned.
