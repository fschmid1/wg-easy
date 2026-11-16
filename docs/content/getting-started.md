---
title: Getting Started
hide:
    - navigation
---

This page explains how to run the `wg-easy` access portal. The guide uses Docker
Compose as a reference. In our examples, we mount the named volume `etc_wireguard` to
`/etc/wireguard` inside the container.

## Preliminary Steps

Before you can deploy the portal, you need:

1. A Linux host that can run WireGuard and a container runtime.
2. A public DNS name or IP address for the WireGuard endpoint.
3. An OpenID Connect provider that exposes a group claim.
4. A supported architecture (x86_64, arm64).

### Host Setup

You need a container runtime (like _Docker_ or _Podman_) and
[Docker Compose][docker-compose]. If you use Podman, read the related
[documentation][docs-podman] first.

[docker-compose]: https://docs.docker.com/compose/
[docs-podman]: ./examples/tutorials/podman-nft.md

## Forward-Auth Proxy

The portal does not talk to an identity provider directly. It expects a proxy in front of
it that authenticates the user and forwards their identity as headers. The reference setup
is **Traefik + Authentik**:

1. In Authentik, create a Proxy provider and an Application, and bind them to an outpost.
   Set the external host to the portal's public URL.
2. Add an authorization policy to the application. Users who fail it are stopped at the
   proxy and never reach the portal.
3. Configure Traefik `forwardAuth` to copy `X-authentik-username`, `X-authentik-groups`,
   `X-authentik-email`, `X-authentik-name`, and `X-authentik-uid` to the portal.

Only members of the groups listed in `AUTH_ALLOWED_GROUPS` may request a configuration.
The portal checks that list when it creates a session; the proxy's own policy is checked on
every request. Removing a user from the Authentik application blocks the portal
immediately, while an already-issued WireGuard peer ends with its session.

See [Proxy Authentication](./advanced/config/external-authentication.md) for the Traefik
configuration, the header mapping, and an optional email-domain gate.

## Deploying the Image

### Tagging Convention

[Our CI][github-ci] builds, tests, and pushes images to:

1. GitHub Container Registry ([`ghcr.io/wg-easy/wg-easy`][ghcr-image])
2. Codeberg Container Registry ([`codeberg.org/wg-easy/wg-easy`][codeberg-image])

| tag           | Type                            | Example                                                       | Description                                                                   |
| ------------- | ------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `15`          | latest minor for that major tag | `ghcr.io/wg-easy/wg-easy:15`                                  | latest features for specific major versions, no breaking changes, recommended |
| `15.0`        | latest patch for that minor tag | `ghcr.io/wg-easy/wg-easy:15.0`                                | latest patches for specific minor version                                     |
| `15.0.0`      | specific tag                    | `ghcr.io/wg-easy/wg-easy:15.0.0`                              | specific release, no updates                                                  |
| `edge`        | push to `master`                | `ghcr.io/wg-easy/wg-easy:edge`                                | mostly unstable, gets frequent package and code updates                       |
| `development` | pull requests                   | `ghcr.io/wg-easy/wg-easy:development`                         | used for development, testing code from PRs                                   |
| `latest`      | latest tag                      | `ghcr.io/wg-easy/wg-easy:latest` or `ghcr.io/wg-easy/wg-easy` | points to the v14 release, should be avoided                                  |

When publishing a tag we follow the [Semantic Versioning][semver] specification. Pin to
the latest major version to avoid breaking changes (e.g. `15`), avoid using the `latest`
tag.

[github-ci]: https://github.com/wg-easy/wg-easy/actions
[ghcr-image]: https://github.com/wg-easy/wg-easy/pkgs/container/wg-easy
[codeberg-image]: https://codeberg.org/wg-easy/-/packages/container/wg-easy/15
[semver]: https://semver.org/

### Required environment

```dotenv
TRUSTED_PROXIES=172.18.0.0/16
AUTH_ALLOWED_GROUPS=vpn-users
VPN_HOST=vpn.example.com
```

The container refuses to start when `TRUSTED_PROXIES` or the allowed groups are missing.
`TRUSTED_PROXIES` must contain the address or CIDR that the portal sees for the proxy.
`VPN_HOST` is the host name or address written into every generated configuration.

Start it with:

```shell
docker compose up -d
```

The portal listens on `51821/tcp` and WireGuard on `51820/udp` by default. Terminate TLS
at the proxy and keep the portal reachable only through it. Keep `INSECURE=false` for
HTTPS deployments so the session cookie is marked `Secure`.

/// danger | Use the Correct Commands For Stopping and Starting `wg-easy`

**Use `sudo docker compose up / down`, not `sudo docker compose start / stop`**. Otherwise, the container is not properly destroyed and you may experience problems during startup because of inconsistent state.

///

### Follow tutorials

- [Basic Installation with Docker Compose (Recommended)](./examples/tutorials/basic-installation.md)
- [Simple Installation with Docker Run](./examples/tutorials/docker-run.md)
- [Advanced Installation with Podman](./examples/tutorials/podman-nft.md)

## First login

Open the portal. It sends you straight to your identity provider, then back to the
portal once you are signed in. Press **Generate config** and download the `.conf` file
or show the QR code immediately: the configuration is delivered **once**. Import it
into a WireGuard client and connect within the connect deadline (10 minutes by
default). The grant expires after 8 hours, or immediately when you log out.

After the configuration has been delivered, the private key is erased and cannot be
shown again. Use **Generate config** to replace it; issuance is rate-limited.
