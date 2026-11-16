import type { PortalUser } from '#shared/contracts/identity';

type IdentityContext = {
  user?: PortalUser;
  denied?: boolean;
};

export default defineNuxtRouteMiddleware(async () => {
  const authStore = useAuthStore();

  // The identity middleware already resolved the visitor for this render.
  // Reading it here avoids a second request to the app's own API.
  if (import.meta.server) {
    const context = useRequestEvent()?.context as IdentityContext | undefined;
    authStore.userData = context?.user ?? null;
    authStore.denied = context?.denied ?? false;
    return;
  }

  // Hydration already carries the server's resolution; only refresh when the
  // store is empty (for example after a client-side navigation).
  if (!authStore.userData && !authStore.denied) {
    authStore.userData = await authStore.getSession();
  }
});
