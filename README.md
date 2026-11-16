# WireGuard Easy

[![Build & Publish latest Image](https://github.com/wg-easy/wg-easy/actions/workflows/deploy.yml/badge.svg)](https://github.com/wg-easy/wg-easy/actions/workflows/deploy.yml)
[![Lint](https://github.com/wg-easy/wg-easy/actions/workflows/lint.yml/badge.svg?branch=master)](https://github.com/wg-easy/wg-easy/actions/workflows/lint.yml)
[![GitHub Stars](https://img.shields.io/github/stars/wg-easy/wg-easy)](https://github.com/wg-easy/wg-easy/stargazers)
[![License](https://img.shields.io/github/license/wg-easy/wg-easy)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/wg-easy/wg-easy)](https://github.com/wg-easy/wg-easy/releases/latest)
[![Image Pulls](https://img.shields.io/badge/image_pulls-28M+-blue)](https://github.com/wg-easy/wg-easy/pkgs/container/wg-easy)

This build is an **access portal** for WireGuard that runs behind a **forward-auth
proxy** (Traefik + Authentik by default). The proxy authenticates the user and forwards
their identity as headers; the portal issues one short-lived configuration per session,
which the user downloads once and connects with. The tunnel and the web session end on
logout or timeout.

There is no admin UI, no password login, no user management, and no long-lived peer.
Everything is configured through environment variables.

## Features

- Proxy-header authentication with an allow-listed group. Headers from anything but the
  configured proxy are ignored.
- One configuration per login session, downloadable as `.conf` or QR exactly once.
- The private key is erased as soon as a delivery succeeds.
- A grant must be downloaded and connected within 10 minutes, and expires after 8 hours.
- Logging out removes the current session and its WireGuard peer immediately.
- Users can see and revoke all of their live grants, including ones from other sessions.
- Three live grants per user at most; the oldest is evicted by a fourth login.
- Re-issuing a configuration is rate-limited.
- Per-grant MTU (default 1300) and DNS settings.
- Optional Prometheus and JSON metrics (`METRICS_ENABLED=true`).
- IPv6, multi-client CIDR layouts, and experimental AmneziaWG support.
- Fail-closed revocation and boot-time reconciliation, so a deleted grant never
  survives a restart.

The full behaviour and timer contract are documented in
[docs/access-portal-design.md](docs/access-portal-design.md).

## Installation

You need a WireGuard host, Docker, and a forward-auth proxy. The documented setup uses
**Authentik** with the **Traefik** `forwardAuth` middleware.

Create a `compose.yml` with the settings from
[docker-compose.yml](docker-compose.yml), then provide at least:

```dotenv
TRUSTED_PROXIES=172.18.0.0/16
AUTH_ALLOWED_GROUPS=vpn-users
VPN_HOST=vpn.example.com
```

`TRUSTED_PROXIES` must contain the address or CIDR that the portal sees for the proxy.
Configure the proxy to copy `X-authentik-username`, `X-authentik-groups`,
`X-authentik-email`, `X-authentik-name`, and `X-authentik-uid` to the portal; see
[docs/content/advanced/config/external-authentication.md](docs/content/advanced/config/external-authentication.md).

Start it with:

```shell
docker compose up -d
```

The portal listens on port `51821` (HTTP) and must only be reachable through the proxy.
Leave `INSECURE=false` behind TLS so session cookies are marked `Secure`.

The container starts only when `TRUSTED_PROXIES` and `AUTH_ALLOWED_GROUPS` are set.
Upgrading from an earlier release is destructive: start once with
`PORTAL_WIPE_LEGACY=1` to remove long-lived clients and legacy accounts.

The documentation site has the full configuration reference:
[https://wg-easy.github.io/wg-easy/latest](https://wg-easy.github.io/wg-easy/latest)

## Development

### Prerequisites

- Docker
- Node LTS with corepack enabled

### Dev server

`pnpm dev` starts the portal behind a disposable mock forward-auth proxy, so no external
IdP is needed:

```shell
pnpm dev
```

Open <http://localhost:51821>. The mock proxy adds the identity headers and signs the
configured user in automatically (`Dev User`, groups: `vpn-users`). Override the mock
user with `MOCK_AUTH_NAME`, `MOCK_AUTH_EMAIL`, `MOCK_AUTH_USERNAME`, and
`MOCK_AUTH_GROUPS`. To develop against a real proxy, remove the `mock-auth` service,
publish the portal's port to your proxy, and set `TRUSTED_PROXIES` and the `AUTH_*`
variables.

### Checks

```shell
cd src
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test:unit
```

End-to-end tests build the image and start a disposable stack with a mock forward-auth
proxy:

```shell
cd src
pnpm test:e2e:typecheck
pnpm test:e2e
```

## License

This project is licensed under the AGPL-3.0-only License - see the [LICENSE](LICENSE) file for details

This project is not affiliated, associated, authorized, endorsed by, or in any way officially connected with Jason A. Donenfeld, ZX2C4 or Edge Security

"WireGuard" and the "WireGuard" logo are registered trademarks of Jason A. Donenfeld
