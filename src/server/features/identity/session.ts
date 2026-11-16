import { createHash, randomBytes } from 'node:crypto';

import {
  createError,
  deleteCookie,
  getCookie,
  setCookie,
  type RequestEvent,
} from 'nuxt/server';

import * as grants from '#server/features/vpn/grants';
import { publicUser } from '#server/features/identity';
import {
  assertAllowedAccess,
  identityFromHeaders,
  type ProxyIdentity,
} from '#server/features/identity/headers';
import { getDatabase } from '#db';
import type { UserType } from '#db/repositories/user/types';
import {
  AUTH_ENV,
  SESSION_ENV,
  SERVER_DEBUG,
  WG_ENV,
} from '#server/utils/config';
import type { PortalUser } from '#shared/contracts/identity';

const SESSION_COOKIE = 'wg-portal';

export type IdentityResolution = {
  user?: PortalUser;
  /** The proxy vouched for a user that the portal's allow-lists reject. */
  denied?: boolean;
};

/**
 * Resolves the request's portal user. A live portal session wins; otherwise a
 * trusted identity header provisions a user and starts a session.
 */
export async function resolveIdentity(
  event: RequestEvent
): Promise<IdentityResolution> {
  const identity = identityFromHeaders(event);
  const session = await userFromSession(event);

  if (session && (!identity || sameIdentity(session.user, identity))) {
    return { user: publicUser(session.user) };
  }
  if (session) {
    // The proxy now vouches for a different user in this browser. The old
    // session and its grant must not carry over to them.
    SERVER_DEBUG('Proxy identity changed; ending the previous session');
    await endSession(session.sessionId);
  }

  if (!identity) {
    return {};
  }

  try {
    assertAllowedAccess(identity);
  } catch {
    return { denied: true };
  }

  const user = await upsertUser(identity);
  if (!user.enabled) {
    // An account can be disabled in the database; never vouch for it.
    return { denied: true };
  }
  await grants.enforceCap(user.id);
  await createSession(event, user.id);
  SERVER_DEBUG(`New portal session for user ${user.id} (${user.username})`);
  return { user: publicUser(user) };
}

function sameIdentity(user: UserType, identity: ProxyIdentity) {
  return user.oauthProvider === 'proxy' && user.oauthId === identity.subject;
}

async function userFromSession(
  event: RequestEvent
): Promise<{ user: UserType; sessionId: string } | undefined> {
  const token = getCookie(event, SESSION_COOKIE);
  if (!token) {
    return undefined;
  }
  const sessionId = hashToken(token);
  const row = await getDatabase().sessions.get(sessionId);
  if (!row || row.revokedAt) {
    return undefined;
  }
  const now = Date.now();
  if (now >= Date.parse(row.expiresAt)) {
    await endSession(sessionId);
    return undefined;
  }
  if (now - Date.parse(row.lastSeenAt) > SESSION_ENV.IDLE) {
    await endSession(sessionId);
    return undefined;
  }
  if (now - Date.parse(row.lastSeenAt) > 60_000) {
    await getDatabase().sessions.touch(sessionId, new Date(now).toISOString());
  }
  const user = await getDatabase().users.get(row.userId);
  if (!user || !user.enabled) {
    return undefined;
  }
  return { user, sessionId };
}

async function upsertUser(info: ProxyIdentity) {
  return getDatabase().transaction(async ({ users }) => {
    const linked = await users.getByOAuth('proxy', info.subject);
    if (linked) {
      return linked;
    }
    // A user provisioned by the previous OIDC build keeps their row and
    // grants; the provider link is simply rewritten.
    const existing = info.email
      ? await users.getByEmail(info.email)
      : undefined;
    if (existing) {
      await users.update(existing.id, {
        oauthProvider: 'proxy',
        oauthId: info.subject,
      });
      return {
        ...existing,
        oauthProvider: 'proxy',
        oauthId: info.subject,
      };
    }
    let username = info.username;
    for (let suffix = 1; await users.getByUsername(username); suffix++) {
      username = `${info.username}-${suffix}`;
    }
    const [created] = await users.insert({
      username,
      password: null,
      email: info.email,
      name: info.name,
      role: 2,
      totpVerified: false,
      enabled: true,
      oauthProvider: 'proxy',
      oauthId: info.subject,
    });
    if (!created) {
      throw new Error('Failed to create user');
    }
    return created;
  });
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

async function createSession(event: RequestEvent, userId: number) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_ENV.ABSOLUTE).toISOString();
  await getDatabase().sessions.create(hashToken(token), userId, expiresAt);
  setCookie(event, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: !WG_ENV.INSECURE,
    path: '/',
    maxAge: Math.floor(SESSION_ENV.ABSOLUTE / 1000),
  });
}

export async function currentSessionId(event: RequestEvent) {
  const token = getCookie(event, SESSION_COOKIE);
  return token ? hashToken(token) : undefined;
}

/** Reads the user that the identity middleware already resolved. */
export function getCurrentUser(event: RequestEvent): PortalUser {
  const context = event.context as IdentityResolution;
  if (context.user) {
    return context.user;
  }
  if (context.denied) {
    throw createError({ status: 403, statusText: 'Access denied' });
  }
  throw createError({ status: 401, statusText: 'Not authenticated' });
}

/** Revokes the current session and its grant, then clears the cookie. */
export async function destroySession(event: RequestEvent) {
  const id = await currentSessionId(event);
  if (id) {
    await endSession(id);
  }
  deleteCookie(event, SESSION_COOKIE, { path: '/' });
}

/** Fails closed: the session ends even if the peer removal has to be retried. */
async function endSession(id: string) {
  try {
    await grants.revokeSessionGrants(id);
  } catch (error) {
    SERVER_DEBUG('Failed to revoke a grant while ending a session:', error);
  } finally {
    await getDatabase().sessions.revoke(id);
  }
}

/**
 * Where the browser goes after the local session ends. The forward-auth proxy
 * owns the SSO session, so signing out there is the only way to end it.
 */
export function logoutUrl(): string | null {
  return AUTH_ENV.LOGOUT_URL ?? null;
}
