import { expect, test } from './fixtures';
import { login, loginDenied, logout } from './helpers';

test('requests without proxy identity are refused', async ({ page }) => {
  const anonymous = await page.request.get('/api/grants', {
    headers: { 'x-mock-anonymous': '1' },
  });
  expect(anonymous.status()).toBe(401);
});

test('proxy identity signs the user in and logout ends the session', async ({
  page,
  app,
}) => {
  await login(page);
  expect((await page.request.get('/api/grants')).status()).toBe(200);

  await logout(page);
  expect((await page.request.get('/api/grants')).status()).toBe(401);
  // State-changing requests need a same-origin Origin header (CSRF check).
  const write = await page.request.post('/api/grants', {
    headers: { origin: app.url },
  });
  expect(write.status()).toBe(401);
});

test('signing in again after logout starts a new session', async ({ page }) => {
  await login(page);
  await logout(page);

  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('Signed in as', { exact: true })).toBeVisible();
  expect((await page.request.get('/api/grants')).status()).toBe(200);
});

test.describe('group entitlement', () => {
  test.use({ groups: 'some-other-group' });

  test('a user outside the allowed group is refused', async ({ page }) => {
    await loginDenied(page);
    expect((await page.request.get('/api/grants')).status()).toBe(403);
  });
});
