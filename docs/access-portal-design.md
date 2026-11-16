# Access Portal — Design Specification

Status: agreed and implemented.
This supersedes the previous "admin UI for long-lived WireGuard clients" purpose.

## Purpose

A self-service portal behind a forward-auth proxy (Traefik + Authentik), where a user
requests **one short-lived WireGuard config per portal session**, must connect promptly,
and loses both the tunnel and the session on logout or timeout. There is no user
management, no admin UI, no password authentication, and no long-lived peers.

## Invariants

- **Identity** is the proxy's subject header (Authentik `uid`), matched to a local user
  row and auto-provisioned on the first authorized request.
- **Authorization** is membership in an allow-listed group from the proxy header. It is
  evaluated when a session is created and fails closed when the header is missing or
  empty. The proxy also enforces its own policy on every request.
- A **web session** and a **grant** (WireGuard peer) have separate lifetimes, but a
  grant never outlives the web session that owns it.
- One session owns at most **one live grant**.
- One user owns at most **three live grants** across all sessions.
- No peer exists until the user clicks **Generate config**.

## Authentication

The portal trusts identity headers only from the addresses in `TRUSTED_PROXIES`, and
only when the request already originates from the proxy (or the app's loopback during
SSR). A client that reaches the container directly cannot forge them.

1. On every page and API request, a Nitro middleware resolves the request: a live
   portal session wins, otherwise the proxy identity headers are read.
2. The group list (`X-authentik-groups`, pipe-separated) and optional email domain are
   checked against `AUTH_ALLOWED_GROUPS` / `AUTH_ALLOWED_DOMAINS`. A rejection leaves
   the page in a generic "access denied" state that never names the group.
3. The user is upserted by the subject header (falling back to the username); a
   **DB-backed session** is created. The cookie holds a random 256-bit token; the DB
   stores only its hash. Cookie is `httpOnly`, `SameSite=Lax`, `Secure` unless
   `INSECURE`, absolute lifetime 8 h, rolling idle 30 min.
4. If the user already has three live grants, the oldest grant **and its session** are
   revoked before the new session is issued.
5. Logout revokes the current grant (peer removed immediately), deletes the session, and
   redirects to `AUTH_LOGOUT_URL` (`/outpost.goauthentik.io/sign_out` by default) so the
   proxy ends the SSO session too. That step is best effort and never blocks the local
   revoke.

Password, TOTP, Google, GitHub, account linking, OIDC client credentials, and the setup
wizard do not exist.

## Grant lifecycle

All deadlines are measured **from issuance** (the moment the user clicks Generate config),
except idle timeout which is disabled by default.

```
Generate -> issued (not revealed) --reveal--> delivered --handshake--> connected --8h--> revoked
                  |                              |                          |
                  |                              +-- logout/revoke --------> revoked
                  +-- download window (10 min) --> revoked (never usable)
                  +-- connect deadline (10 min) -> revoked
```

- Download window: **10 min**. Connect deadline: **10 min**. Max lifetime: **8 h**.
- Idle timeout: **off** by default; when enabled it is measured from the last handshake.
- Re-issue inside a session revokes the current grant and mints a new one with fresh
  timers. Limit: **3 per hour per user**, shared bucket.
- Peers are removed with `wg set <if> peer <key> remove` plus `syncconf`, using the
  existing lifecycle queue. A failed removal marks the grant revoked anyway (fail closed)
  and is retried in the background. Boot reconciliation runs **before** `vpn.start()`.

## One-time reveal

- Two actions: **Download .conf** and **Show QR**. Whichever first delivers successfully
  burns the grant. A transfer that is aborted before the response finishes does **not**
  burn.
- On burn: `revealed_at` is set and the client **private key is cleared immediately**
  (empty-string sentinel, because the legacy column is `NOT NULL`). The public key and
  PSK are retained for the peer's life. Responses use `Cache-Control: no-store`.
- Afterwards the portal shows "config already delivered — it cannot be shown again" and
  offers **Generate new config**.

## Peer list

- Shows the user's **live grants only**, across all their sessions, named from the
  User-Agent with a timestamp fallback.
- Any session can revoke any of the user's grants. Revoking another session's grant does
  not end that web session; it may re-issue.
- No history, no audit table, no "log out everywhere" action.

## Persistence

- The legacy `clients_table` is reused as the grant table: one row is one live peer owned
  by one session. It gains `session_id`, `revealed_at`, and `first_handshake_at`; the
  private key is an empty string after reveal.
- `sessions_table` (new): hashed token, user, created/last-seen/absolute-expiry/revoked-at.
- `users_table` is reused, keyed to the proxy subject through `oauth_provider='proxy'` and
  `oauth_id`. Rows from the OIDC build are relinked by email. It also stores the sliding
  issuance counter (`grant_issued_count`, `grant_window_start`). Legacy columns remain for
  migration compatibility.
- `interfaces` and `user_configs` remain the persisted effective configuration; environment
  variables override them at boot.
- `one_time_links` and `/cnf/[token]` are removed.

## Environment

| Area           | Variables                                                                                                                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authentication | `TRUSTED_PROXIES` (required), `AUTH_ALLOWED_GROUPS` (required), `AUTH_USER_HEADER`, `AUTH_SUBJECT_HEADER`, `AUTH_EMAIL_HEADER`, `AUTH_NAME_HEADER`, `AUTH_GROUPS_HEADER`, `AUTH_GROUPS_SEPARATOR`, `AUTH_ALLOWED_DOMAINS`, `AUTH_LOGOUT_URL`     |
| WireGuard      | `VPN_HOST`, `VPN_PORT`, `WG_INTERFACE`, `VPN_DNS`, `VPN_MTU` (1300), `VPN_KEEPALIVE` (25), `VPN_ALLOWED_IPS`, `VPN_IPV4_CIDR`, `VPN_IPV6_CIDR`, `VPN_IPV6_ENABLED`, `WG_PRE_UP`, `WG_POST_UP`, `WG_PRE_DOWN`, `WG_POST_DOWN`, `EXPERIMENTAL_AWG` |
| Grants         | `GRANT_DOWNLOAD_WINDOW` (10m), `GRANT_CONNECT_DEADLINE` (10m), `GRANT_MAX_LIFETIME` (8h), `GRANT_IDLE_TIMEOUT` (off), `GRANT_MAX_PER_USER` (3), `GRANT_REISSUE_PER_HOUR` (3)                                                                     |
| Sessions       | `SESSION_ABSOLUTE` (8h), `SESSION_IDLE` (30m)                                                                                                                                                                                                    |
| Ops            | `INSECURE`, `METRICS_ENABLED` (false), `PORTAL_WIPE_LEGACY`                                                                                                                                                                                      |
| Removed        | `PASSWORD`, `PASSWORD_HASH`, `DISABLE_PASSWORD_AUTH`, `INIT_*`, `OAUTH_PROVIDERS`, `OAUTH_AUTO_*`, `OAUTH_OIDC_*`, `OIDC_*`                                                                                                                      |

## Portal page

States: **no grant** (Generate + explanation), **issued** (must-connect countdown,
Download/QR), **delivered** (waiting for first handshake), **connected** (remaining
lifetime, Revoke). An expired or revoked grant drops out of the polled list and the page
returns to **no grant**. Status is polled every 2 s only while a grant exists. No SSE or
WebSockets.

## Removed surface

- Pages: client list, client detail, account page, all admin pages, all setup pages.
- APIs: `/api/client/*`, password/2FA/pending/cancel routes, `/api/me/*`, provider linking,
  `/cnf/[oneTimeLink]`.
- Components: all client CRUD, bulk actions, search, filters, charts, one-time links, and
  the legacy base/form/UI component library, toasts, and color-mode/composable helpers.
- CLI: `clients:qr`, `db:admin:reset`; the CLI keeps only `--version`/`--help`.
- Kept: the portal page, the logout route, QR SVG rendering, the layout, and metrics
  behind `METRICS_ENABLED`.

## Security posture

Identity headers are read only from trusted proxy addresses; startup refuses to run
without `TRUSTED_PROXIES`; group checks fail closed; `SameSite=Lax`, `HttpOnly` session
cookies; hashed session tokens; a per-user issuance limit; `no-store` on reveal; private
keys never persist past reveal; generic access-denied page; structured grant lifecycle
logs without a DB audit trail.

The portal evaluates its group allow-list when a session is created, so it cannot notice
an app-level removal mid-session. The proxy does check its policy on every request, so
removal at the proxy blocks the portal immediately. Existing WireGuard peers end with
their session, at most the grant's 8 h maximum lifetime.

## Upgrade

Startup refuses to run without `TRUSTED_PROXIES` and `AUTH_ALLOWED_GROUPS`. If legacy
long-lived clients exist, startup requires `PORTAL_WIPE_LEGACY=1`, then drops legacy
users, clients, and one-time links while keeping interface and user-config settings.
There is no setup wizard, no `INIT_*` seeding, and no rollback path.

## Test plan

Unit: timer origins, reveal burn versus aborted transfer, the full revoke matrix,
fail-closed group check, session absolute/idle expiry, cap and eviction, re-issue limit,
boot reconciliation, and the legacy-wipe guard.

E2E (mock forward-auth proxy): auto sign-in from headers, generate, download, connect,
logout kills the tunnel; a non-group user is denied; requests without identity headers
are rejected; expiry paths run against a controllable clock.
