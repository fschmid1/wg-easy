import { createError, getRequestIP, type RequestEvent } from 'nuxt/server';

import { AUTH_ENV, WG_ENV } from '#server/utils/config';
import { isTrustedProxy } from '#server/utils/trustedProxy';

/**
 * Requests originating on the app's own loopback are trusted: Nitro renders
 * the page with an internal request that must not be treated as a stranger.
 * Remote clients can never appear to come from loopback.
 */
const LOOPBACK = ['127.0.0.1/32', '::1/128'];

export type ProxyIdentity = {
  /** Stable provider identifier; the username is only a fallback. */
  subject: string;
  username: string;
  name: string;
  email: string | null;
  groups: string[];
};

/**
 * Identity headers are only read from the forward-auth proxy. A client that
 * reaches the app directly cannot forge them.
 */
export function isTrustedAuthSource(event: RequestEvent) {
  const address = getRequestIP(event);
  if (!address) {
    return false;
  }
  return (
    isTrustedProxy(address, LOOPBACK) ||
    isTrustedProxy(address, WG_ENV.TRUSTED_PROXIES)
  );
}

export function identityFromHeaders(
  event: RequestEvent
): ProxyIdentity | undefined {
  if (!isTrustedAuthSource(event)) {
    return undefined;
  }

  const headers = event.req.headers;
  const username = header(headers, AUTH_ENV.USER_HEADER);
  if (!username) {
    return undefined;
  }

  return {
    subject: header(headers, AUTH_ENV.SUBJECT_HEADER) ?? username,
    username,
    name: header(headers, AUTH_ENV.NAME_HEADER) ?? username,
    email: header(headers, AUTH_ENV.EMAIL_HEADER) ?? null,
    groups: splitValues(
      header(headers, AUTH_ENV.GROUPS_HEADER),
      AUTH_ENV.GROUPS_SEPARATOR
    ),
  };
}

/** Throws 403 unless the identity satisfies the portal's allow-lists. */
export function assertAllowedAccess(identity: ProxyIdentity) {
  assertAllowedDomain(identity.email);
  assertAllowedGroup(identity.groups);
}

function assertAllowedGroup(groups: readonly string[]) {
  // Fail closed: a missing or empty group header never grants access.
  if (!groups.some((group) => AUTH_ENV.ALLOWED_GROUPS.includes(group))) {
    throw createError({ status: 403, statusText: 'Access denied' });
  }
}

function assertAllowedDomain(email: string | null) {
  if (AUTH_ENV.ALLOWED_DOMAINS.length === 0) {
    return;
  }
  // A domain allow-list without an email cannot be evaluated; deny.
  if (!email) {
    throw createError({ status: 403, statusText: 'Access denied' });
  }
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  if (!AUTH_ENV.ALLOWED_DOMAINS.includes(domain)) {
    throw createError({ status: 403, statusText: 'Access denied' });
  }
}

function header(headers: Headers, name: string) {
  const value = headers.get(name)?.trim();
  return value || undefined;
}

/** Splits a list header such as Authentik's `foo|bar|baz`. */
export function splitValues(
  value: string | undefined,
  separator: string
): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(separator)
    .map((entry) => entry.trim())
    .filter(Boolean);
}
