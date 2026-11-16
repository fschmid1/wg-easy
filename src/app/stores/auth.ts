import type { PortalUser } from '#shared/contracts/identity';

export const useAuthStore = defineStore('Auth', () => {
  // Forward the request cookie during SSR so the server already knows whether
  // the visitor has a session and does not render the signed-out portal first.
  const requestFetch = useRequestFetch();
  const userData = useState<PortalUser | null>('user-data', () => null);
  /** The proxy authenticated a user that the portal's allow-lists reject. */
  const denied = useState<boolean>('user-denied', () => false);

  async function getSession() {
    try {
      denied.value = false;
      return await requestFetch<PortalUser>('/api/session');
    } catch (error) {
      denied.value = statusOf(error) === 403;
      return null;
    }
  }

  async function update() {
    userData.value = await getSession();
  }

  return { userData, denied, update, getSession };
});

function statusOf(error: unknown) {
  if (error && typeof error === 'object' && 'status' in error) {
    return (error as { status?: number }).status;
  }
  if (error && typeof error === 'object' && 'statusCode' in error) {
    return (error as { statusCode?: number }).statusCode;
  }
  return undefined;
}
