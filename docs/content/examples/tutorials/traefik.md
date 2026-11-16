---
title: Traefik
---

/// note | Opinionated

This guide is opinionated. If you use other conventions or folder layouts, feel free to change the commands and paths.

///

## Create docker compose project

```shell
sudo mkdir -p /etc/docker/containers/traefik
cd /etc/docker/containers/traefik
```

## Create docker compose file

File: `/etc/docker/containers/traefik/docker-compose.yml`

```yaml
services:
    traefik:
        image: traefik:3.7
        container_name: traefik
        restart: unless-stopped
        ports:
            - '80:80'
            - '443:443/tcp'
            - '443:443/udp'
        volumes:
            - /var/run/docker.sock:/var/run/docker.sock
            - /etc/docker/volumes/traefik/traefik.yml:/traefik.yml:ro
            - /etc/docker/volumes/traefik/traefik_dynamic.yml:/traefik_dynamic.yml:ro
            - /etc/docker/volumes/traefik/acme.json:/acme.json
        networks:
            - traefik

networks:
    traefik:
        external: true
```

## Create traefik.yml

File: `/etc/docker/volumes/traefik/traefik.yml`

```yaml
log:
    level: INFO

entryPoints:
    web:
        address: ':80/tcp'
        http:
            redirections:
                entryPoint:
                    to: websecure
                    scheme: https
    websecure:
        address: ':443/tcp'
        http:
            middlewares:
                - compress@file
                - hsts@file
            tls:
                certResolver: letsencrypt
        http3: {}

api:
    dashboard: true

certificatesResolvers:
    letsencrypt:
        acme:
            email: $mail@example.com$
            storage: acme.json
            httpChallenge:
                entryPoint: web

providers:
    docker:
        watch: true
        network: traefik
        exposedByDefault: false
    file:
        filename: traefik_dynamic.yml

serversTransport:
    insecureSkipVerify: true
```

## Create traefik_dynamic.yml

File: `/etc/docker/volumes/traefik/traefik_dynamic.yml`

```yaml
http:
    middlewares:
        services:
            basicAuth:
                users:
                    - '$username$:$password$'
        compress:
            compress: {}
        hsts:
            headers:
                stsSeconds: 2592000
    routers:
        api:
            rule: Host(`traefik.$example.com$`)
            entrypoints:
                - websecure
            middlewares:
                - services
            service: api@internal

tls:
    options:
        default:
            cipherSuites:
                - TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256
                - TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384
                - TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
            sniStrict: true
```

## Create acme.json

```shell
sudo touch /etc/docker/volumes/traefik/acme.json
sudo chmod 600 /etc/docker/volumes/traefik/acme.json
```

## Create network

```shell
sudo docker network create traefik
```

## Start traefik

```shell
sudo docker compose up -d
```

You can now access the Traefik dashboard at `https://traefik.$example.com$` with the credentials you set in `traefik_dynamic.yml`.

## Forward authentication

The portal has no login of its own, so Traefik must authenticate every request before it
reaches the container. Add the Authentik outpost as a file-provider service and define the
`forwardAuth` middleware in `/etc/docker/volumes/traefik/traefik_dynamic.yml`:

```yaml
http:
    routers:
        authentik:
            rule: Host(`wg-easy.$example.com$`) && PathPrefix(`/outpost.goauthentik.io/`)
            entrypoints:
                - websecure
            service: authentik
            priority: 100
    services:
        authentik:
            loadBalancer:
                servers:
                    - url: 'http://authentik-server:9000'
    middlewares:
        authentik:
            forwardAuth:
                address: 'http://authentik-server:9000/outpost.goauthentik.io/auth/traefik'
                trustForwardHeader: true
                authResponseHeaders:
                    - X-authentik-username
                    - X-authentik-groups
                    - X-authentik-email
                    - X-authentik-name
                    - X-authentik-uid
```

`authentik-server` is the Authentik server container on the same Docker network. Create a
Proxy provider and an Application in Authentik for `https://wg-easy.$example.com$`, and add
an authorization policy for the groups that may request access.

## Add Labels to `wg-easy`

Attach the router to the middleware and put the container on the same network. The portal
must not be reachable without Traefik:

```yaml
services:
  wg-easy:
    ...
    container_name: wg-easy
    environment:
      - TRUSTED_PROXIES=172.18.0.0/16
      - AUTH_ALLOWED_GROUPS=vpn-users
    networks:
      ...
      traefik: {}
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.wg-easy.rule=Host(`wg-easy.$example.com$`)"
      - "traefik.http.routers.wg-easy.entrypoints=websecure"
      - "traefik.http.routers.wg-easy.service=wg-easy"
      - "traefik.http.routers.wg-easy.middlewares=authentik@file"
      - "traefik.http.services.wg-easy.loadbalancer.server.port=51821"
      - "traefik.docker.network=traefik"
    ...

networks:
  ...
  traefik:
    external: true
```

`TRUSTED_PROXIES` takes IP addresses or CIDRs, not container names. Use the subnet of the
Docker network that Traefik and `wg-easy` share (`docker network inspect traefik`), or pin
Traefik to a static address and list that. Do not publish port `51821` on a public
interface.

## Restart `wg-easy`

```shell
cd /etc/docker/containers/wg-easy
sudo docker compose up -d
```

You can now access `wg-easy` at `https://wg-easy.$example.com$`; Authentik decides who may
sign in and the portal decides who may request a configuration.

## Rate Limiting

`wg-easy` does not implement rate limiting. Configure a Traefik rate limit middleware or
an external tool such as CrowdSec if you need it. Protect only these paths:

- `/api/grants`
- `/api/grants/*`
- `/api/auth/logout`

For example:

```yaml
labels:
    - 'traefik.http.routers.wg-easy-rate-limit.rule=Host(`wg-easy.$example.com$`) && (Path(`/api/grants`) || PathPrefix(`/api/grants/`) || Path(`/api/auth/logout`))'
    - 'traefik.http.routers.wg-easy-rate-limit.entrypoints=websecure'
    - 'traefik.http.routers.wg-easy-rate-limit.service=wg-easy'
    - 'traefik.http.routers.wg-easy-rate-limit.middlewares=wg-easy-rate-limit,authentik@file'
    - 'traefik.http.routers.wg-easy-rate-limit.priority=100'
    - 'traefik.http.middlewares.wg-easy-rate-limit.ratelimit.average=5'
    - 'traefik.http.middlewares.wg-easy-rate-limit.ratelimit.period=1m'
    - 'traefik.http.middlewares.wg-easy-rate-limit.ratelimit.burst=5'
```

Adjust `average`, `period`, and `burst` for your deployment.
