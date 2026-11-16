import { describe, expect, test } from 'vitest';

import { databaseFixture } from '../helpers/database';
import { requestEvent } from '../helpers/request';

import {
  assertAllowedAccess,
  identityFromHeaders,
  splitValues,
} from '#server/features/identity/headers';
import { isGrantExpired } from '#server/features/vpn/lifecycle';
import { AUTH_ENV, parseDuration } from '#server/utils/config';

const trusted = '10.1.2.3';
const untrusted = '8.8.8.8';

function headers(overrides: Record<string, string> = {}) {
  return {
    'x-authentik-username': 'alice',
    'x-authentik-uid': 'uid-alice',
    'x-authentik-email': 'alice@example.com',
    'x-authentik-name': 'Alice Doe',
    'x-authentik-groups': 'vpn-users|staff',
    ...overrides,
  };
}

describe('proxy identity', () => {
  test('reads identity and groups from Authentik headers', () => {
    const identity = identityFromHeaders(
      requestEvent(
        'http://portal.test/api/session',
        { headers: headers() },
        trusted
      )
    );
    expect(identity).toEqual({
      subject: 'uid-alice',
      username: 'alice',
      name: 'Alice Doe',
      email: 'alice@example.com',
      groups: ['vpn-users', 'staff'],
    });
  });

  test('falls back to the username when the subject header is missing', () => {
    const identity = identityFromHeaders(
      requestEvent(
        'http://portal.test/api/session',
        { headers: headers({ 'x-authentik-uid': '' }) },
        trusted
      )
    );
    expect(identity?.subject).toBe('alice');
  });

  test('ignores headers from an untrusted source', () => {
    expect(
      identityFromHeaders(
        requestEvent(
          'http://portal.test/api/session',
          { headers: headers() },
          untrusted
        )
      )
    ).toBeUndefined();
  });

  test('ignores requests without an identity header', () => {
    expect(
      identityFromHeaders(
        requestEvent('http://portal.test/api/session', {}, trusted)
      )
    ).toBeUndefined();
  });

  test('splits list headers on the configured separator', () => {
    expect(splitValues('vpn-users|staff', '|')).toEqual(['vpn-users', 'staff']);
    expect(splitValues(' vpn-users , staff ', ',')).toEqual([
      'vpn-users',
      'staff',
    ]);
    expect(splitValues(undefined, '|')).toEqual([]);
    expect(splitValues('||', '|')).toEqual([]);
  });
});

describe('group entitlement', () => {
  const identity = {
    subject: 'uid',
    username: 'alice',
    name: 'Alice',
    email: 'alice@example.com',
    groups: ['vpn-users'],
  };

  test('an allow-listed group is accepted', () => {
    expect(() => assertAllowedAccess(identity)).not.toThrow();
  });

  test('a missing or unlisted group is refused', () => {
    expect(() => assertAllowedAccess({ ...identity, groups: [] })).toThrow();
    expect(() =>
      assertAllowedAccess({ ...identity, groups: ['some-other-group'] })
    ).toThrow();
  });
});

describe('email-domain entitlement', () => {
  const identity = {
    subject: 'uid',
    username: 'alice',
    name: 'Alice',
    email: 'alice@example.com',
    groups: ['vpn-users'],
  };

  function withAllowedDomains(domains: string[], run: () => void) {
    const original = AUTH_ENV.ALLOWED_DOMAINS;
    AUTH_ENV.ALLOWED_DOMAINS = domains;
    try {
      run();
    } finally {
      AUTH_ENV.ALLOWED_DOMAINS = original;
    }
  }

  test('an unlisted domain is refused', () => {
    withAllowedDomains(['other.test'], () => {
      expect(() => assertAllowedAccess(identity)).toThrow();
    });
  });

  test('the domain comparison ignores case', () => {
    withAllowedDomains(['example.com'], () => {
      expect(() =>
        assertAllowedAccess({ ...identity, email: 'Alice@Example.COM' })
      ).not.toThrow();
    });
  });

  test('an allow-list without an email denies', () => {
    withAllowedDomains(['example.com'], () => {
      expect(() => assertAllowedAccess({ ...identity, email: null })).toThrow();
    });
  });
});

describe('duration parsing', () => {
  test('parses units and bare seconds', () => {
    expect(parseDuration('X', '30s', 1)).toBe(30_000);
    expect(parseDuration('X', '10m', 1)).toBe(600_000);
    expect(parseDuration('X', '8h', 1)).toBe(28_800_000);
    expect(parseDuration('X', '45', 1)).toBe(45_000);
    expect(parseDuration('X', undefined, 7)).toBe(7);
  });

  test('rejects malformed values', () => {
    expect(() => parseDuration('X', 'soon', 1)).toThrow();
    expect(() => parseDuration('X', '-5m', 1)).toThrow();
  });
});

describe('grant deadlines', () => {
  const base = {
    createdAt: new Date('2026-01-01T10:00:00.000Z').toISOString(),
    expiresAt: new Date('2026-01-01T18:00:00.000Z').toISOString(),
    revealedAt: null,
    firstHandshakeAt: null,
  };

  test('a fresh grant is live', () => {
    expect(isGrantExpired(base, Date.parse('2026-01-01T10:00:01.000Z'))).toBe(
      false
    );
  });

  test('an undelivered grant dies with the download window', () => {
    expect(isGrantExpired(base, Date.parse('2026-01-01T10:10:01.000Z'))).toBe(
      true
    );
  });

  test('a delivered but unconnected grant dies with the connect deadline', () => {
    expect(
      isGrantExpired(
        { ...base, revealedAt: '2026-01-01T10:01:00.000Z' },
        Date.parse('2026-01-01T10:10:01.000Z')
      )
    ).toBe(true);
  });

  test('a connected grant lives until the hard lifetime', () => {
    const connected = {
      ...base,
      revealedAt: '2026-01-01T10:01:00.000Z',
      firstHandshakeAt: '2026-01-01T10:02:00.000Z',
    };
    expect(
      isGrantExpired(connected, Date.parse('2026-01-01T17:59:00.000Z'))
    ).toBe(false);
    expect(
      isGrantExpired(connected, Date.parse('2026-01-01T18:00:01.000Z'))
    ).toBe(true);
  });
});

describe('one-time reveal', () => {
  test('only the first claim wins and a released claim can be retried', async () => {
    const { store } = await databaseFixture();
    const [user] = await store.users.insert({
      username: 'alice',
      password: null,
      email: 'alice@example.com',
      name: 'Alice',
      role: 2,
      totpVerified: false,
      enabled: true,
      oauthProvider: 'proxy',
      oauthId: 'uid-alice',
    });
    const [grant] = await store.clients.insert({
      userId: user!.id,
      sessionId: 'session-a',
      interfaceId: 'wg0',
      name: 'Firefox · Linux',
      ipv4Address: '10.8.0.2',
      ipv6Address: 'fdcc:ad94:bacf:61a4::cafe:2',
      privateKey: 'private',
      publicKey: 'public',
      serverAllowedIps: [],
      persistentKeepalive: 25,
      enabled: true,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const id = grant!.clientId;
    const at = new Date().toISOString();

    expect(await store.clients.claimReveal(id, at)).toBe(true);
    expect(await store.clients.claimReveal(id, at)).toBe(false);

    await store.clients.releaseReveal(id, at);
    expect(await store.clients.claimReveal(id, at)).toBe(true);

    await store.clients.burnPrivateKey(id);
    expect((await store.clients.get(id))?.privateKey).toBe('');
    await store.clients.releaseReveal(id, at);
    expect(await store.clients.claimReveal(id, at)).toBe(false);
  });
});

describe('sessions', () => {
  test('revoked and expired sessions are rejected and cleaned up', async () => {
    const { store } = await databaseFixture();
    const [user] = await store.users.insert({
      username: 'bob',
      password: null,
      email: 'bob@example.com',
      name: 'Bob',
      role: 2,
      totpVerified: false,
      enabled: true,
      oauthProvider: 'proxy',
      oauthId: 'uid-bob',
    });

    await store.sessions.create(
      'live-hash',
      user!.id,
      new Date(Date.now() + 3_600_000).toISOString()
    );
    expect(await store.sessions.get('live-hash')).toMatchObject({
      userId: user!.id,
      revokedAt: null,
    });

    await store.sessions.revoke('live-hash');
    expect((await store.sessions.get('live-hash'))?.revokedAt).not.toBeNull();

    await store.sessions.create(
      'expired-hash',
      user!.id,
      new Date(Date.now() - 1000).toISOString()
    );
    await store.sessions.deleteExpired(new Date().toISOString());
    expect(await store.sessions.get('expired-hash')).toBeUndefined();
  });
});
