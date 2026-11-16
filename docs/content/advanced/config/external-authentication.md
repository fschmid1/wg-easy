---
title: Proxy Authentication
---

The portal has no login page and no identity-provider client of its own. It expects to
run behind a forward-auth proxy that authenticates the user and forwards their identity
as request headers. The reference setup is **Traefik + Authentik**, but any proxy that
can set the same headers works.

The portal never contacts the identity provider. It trusts the headers only when the
request arrives from an address listed in [`TRUSTED_PROXIES`](./optional-config.md#trusted-proxies),
and it still enforces its own group and email-domain allow-lists.

## Required variables

| Env                   | Required | Example                 | Description                                                           |
| --------------------- | -------- | ----------------------- | --------------------------------------------------------------------- |
| `TRUSTED_PROXIES`     | yes      | `172.18.0.0/16`         | Address or CIDR of the proxy. Headers from anywhere else are ignored. |
| `AUTH_ALLOWED_GROUPS` | yes      | `vpn-users,contractors` | Groups allowed to request a configuration                             |

`TRUSTED_PROXIES` is the address the portal sees as the TCP peer, which is the proxy —
not the user's browser. When Traefik runs in another container, use the container's
address or its Docker network CIDR.

## Optional variables

| Env                     | Default                            | Description                                                 |
| ----------------------- | ---------------------------------- | ----------------------------------------------------------- |
| `AUTH_USER_HEADER`      | `x-authentik-username`             | Header carrying the username                                |
| `AUTH_SUBJECT_HEADER`   | `x-authentik-uid`                  | Header carrying a stable user identifier                    |
| `AUTH_EMAIL_HEADER`     | `x-authentik-email`                | Header carrying the email address                           |
| `AUTH_NAME_HEADER`      | `x-authentik-name`                 | Header carrying the display name                            |
| `AUTH_GROUPS_HEADER`    | `x-authentik-groups`               | Header carrying the group list                              |
| `AUTH_GROUPS_SEPARATOR` | `\|`                               | Separator used in the group header                          |
| `AUTH_ALLOWED_DOMAINS`  | –                                  | Additional comma-separated email-domain gate                |
| `AUTH_LOGOUT_URL`       | `/outpost.goauthentik.io/sign_out` | Where logout sends the browser; empty disables the redirect |

## Authentik + Traefik

1. In Authentik, create a **Proxy provider** and an **Application**, and bind them to an
   outpost. Set the application's external host to the portal's public URL.
2. Create an authorization policy on the application. That policy is the first, proxy-level
   gate: users who fail it never reach the portal.
3. Configure Traefik to call the outpost for every request and copy its identity headers
   to the portal.

```yaml
http:
    routers:
        authentik:
            rule: Host(`vpn.example.com`) && PathPrefix(`/outpost.goauthentik.io/`)
            service: authentik
            priority: 20

        portal:
            rule: Host(`vpn.example.com`)
            service: portal
            middlewares: [authentik]

    middlewares:
        authentik:
            forwardAuth:
                # Address of the outpost, not the Authentik web UI.
                address: http://authentik-server:9000/outpost.goauthentik.io/auth/traefik
                trustForwardHeader: true
                authResponseHeaders:
                    - X-authentik-username
                    - X-authentik-groups
                    - X-authentik-email
                    - X-authentik-name
                    - X-authentik-uid

    services:
        portal:
            loadBalancer:
                servers:
                    - url: http://wg-easy:51821
```

/// warning | Expose nothing else

The portal must not be reachable except through the proxy. If the container's port is
published on a public interface, a client that reaches it directly cannot forge headers
(its address is not in `TRUSTED_PROXIES`), but it also cannot sign in. Bind the port to
localhost or attach the container only to the proxy's network.

///

## Group header

Authentik sends groups in one pipe-separated header:

```http
X-authentik-groups: vpn-users|contractors
```

A group is required: an empty or missing header is denied. The check fails closed, so a
missing claim never grants access. If your proxy uses a different separator, set
`AUTH_GROUPS_SEPARATOR`.

## Email requirements

Email is optional. If `AUTH_ALLOWED_DOMAINS` is set, the email header must be present and
its domain must be listed; otherwise access is denied.

## Account provisioning

Users are keyed by the subject header (`X-authentik-uid` for Authentik), falling back to
the username. The first authorized request creates a local account; later requests reuse
it. If an account with the same email already exists — for example from the previous OIDC
build — it is linked instead of duplicated. There is no admin UI and no way to edit users
from the portal.

## Sessions

The first request with valid identity headers creates a portal session. The cookie stores
a random token; the database stores only its SHA-256 hash. Cookies are `HttpOnly`,
`SameSite=Lax`, and `Secure` unless `INSECURE=true`. The absolute lifetime is 8 hours and
the rolling idle timeout is 30 minutes by default. A session ends its grant when it
expires.

Group and domain membership are evaluated when the session is created. The proxy
evaluates its own policy on every request, so revoke access there as well.

If the proxy reports a different subject for an existing portal session — for example
because the browser signed in as another user — the old session and its grant end before
the new one starts.

## Logout

Logging out revokes the portal session and its WireGuard peer, then sends the browser to
`AUTH_LOGOUT_URL`. The default `/outpost.goauthentik.io/sign_out` ends the Authentik
session through the outpost; Traefik must route that path to Authentik, as in the example
above. With `AUTH_LOGOUT_URL` empty, the portal only clears its own session.

If the browser returns to the portal while the proxy still considers it signed in, a new
portal session is created. Ending the proxy session is what makes logout complete.
