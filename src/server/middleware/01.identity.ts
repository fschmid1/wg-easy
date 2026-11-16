import { defineEventHandler } from 'nuxt/server';

import { resolveIdentity } from '#server/features/identity/session';

/**
 * Resolves the portal user once per request and stores it on the event
 * context. Public assets are skipped so a page load does not cost several
 * session lookups.
 */
export default defineEventHandler(async (event) => {
  const { pathname } = event.url;
  if (pathname !== '/' && !pathname.startsWith('/api/')) {
    return;
  }
  Object.assign(event.context, await resolveIdentity(event));
});
