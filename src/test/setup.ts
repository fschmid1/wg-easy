// Deterministic environment for modules that read configuration at import time.
process.env.PORT ??= '51821';
process.env.TRUSTED_PROXIES ??= '10.0.0.0/8';
process.env.AUTH_ALLOWED_GROUPS ??= 'vpn-users';
