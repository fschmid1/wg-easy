---
title: Caddy
---

/// note | Opinionated

This guide is opinionated. If you use other conventions or folder layouts, feel free to change the commands and paths.

///

We're using [Caddy](https://caddyserver.com/) here as reverse proxy to serve `wg-easy` on [https://wg-easy.example.com](https://wg-easy.example.com) via TLS.

## Create a docker composition for `caddy`

```txt
.
├── compose.yml
└── Caddyfile

1 directory, 2 files
```

```yaml
# compose.yml

services:
    caddy:
        container_name: caddy
        image: caddy:2.10.0-alpine
        # publish everything you deem necessary
        ports:
            - '80:80/tcp'
            - '443:443/tcp'
            - '443:443/udp'
        networks:
            - caddy
        restart: unless-stopped
        volumes:
            - './Caddyfile:/etc/caddy/Caddyfile:ro'
            - config:/config
            - data:/data

networks:
    caddy:
        name: caddy

volumes:
    config:
    data:
```

```txt
# Caddyfile

{
        # setup your email address
        email mail@example.com
}

wg-easy.example.com {
        # The portal has no login page; Caddy authenticates through Authentik and
        # copies the identity headers to the portal.
        forward_auth authentik-server:9000 {
                uri /outpost.goauthentik.io/auth/caddy
                copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid
        }
        # since the container will share the network with wg-easy
        # we can use the proper container name
        reverse_proxy wg-easy:51821
        tls internal
}
```

...and start it with:

```shell
sudo docker compose up -d
```

## Adapt the docker composition of `wg-easy`

```yaml
services:
  wg-easy:
    # sync container name and port according to Caddyfile
    container_name: wg-easy
    environment:
      # The address Caddy uses to reach the portal.
      - TRUSTED_PROXIES=172.18.0.0/16
      - AUTH_ALLOWED_GROUPS=vpn-users
    # no need to publish the HTTP server anymore
    ports:
      - "51820:51820/udp"
    # add to caddy network
    networks:
      caddy:
    ...

networks:
  caddy:
    external: true
  ...
```

...and restart it with:

```shell
sudo docker compose up -d
```

You can now access `wg-easy` at [https://wg-easy.example.com](https://wg-easy.example.com).
Caddy authenticates through Authentik first; the portal then checks the forwarded groups
against `AUTH_ALLOWED_GROUPS`. Create a Proxy provider and an Application in Authentik for
that host before the first visit.

## Rate Limiting

wg-easy does not implement rate limiting. Configure Caddy, a Caddy rate
limiting module, or an external security tool such as CrowdSec to limit requests
to these paths:

- `/api/grants`
- `/api/grants/*`
- `/api/auth/logout`

Choose limits appropriate for your deployment. When using wg-easy security logs
for detection, configure [`TRUSTED_PROXIES`](../../advanced/config/optional-config.md#trusted-proxies)
so that logged events contain the original client IP address.
Configuring this also enables [CSRF origin checks](../../advanced/api.md#csrf-protection).
