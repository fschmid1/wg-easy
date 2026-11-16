---
title: No Reverse Proxy
---

/// danger | A forward-auth proxy is required

The portal has no login of its own. It reads the signed-in user from headers that a
forward-auth proxy adds to every request. Without a proxy there is nobody to set those
headers, so every request is unauthenticated and the portal is unusable.

///

Exposing `51821/tcp` directly does **not** grant access. Requests that do not arrive
from [`TRUSTED_PROXIES`](../../advanced/config/external-authentication.md) have their
identity headers ignored, and requests from the proxy's own loopback without headers are
treated as anonymous.

If you want a single-host setup, run the proxy on the same machine and keep the portal
bound to loopback:

```yaml
services:
    wg-easy:
        ports:
            - '127.0.0.1:51821:51821/tcp'
        environment:
            - TRUSTED_PROXIES=127.0.0.1/32
            - AUTH_ALLOWED_GROUPS=vpn-users
            - VPN_HOST=vpn.example.com
            - INSECURE=false
```

Then configure your proxy to reach the portal at `http://127.0.0.1:51821` and to set the
identity headers described in
[Proxy Authentication](../../advanced/config/external-authentication.md).
