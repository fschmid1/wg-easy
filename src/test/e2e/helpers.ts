import { text } from 'node:stream/consumers';

import { waitForHydration } from '@nuxt/test-utils/e2e';
import type { Locator, Page } from '@playwright/test';

import { expect } from './fixtures';

export async function goto(page: Page, url: string) {
  await page.goto(url);
  await waitForHydration(page, url, 'hydration');
}

export async function reload(page: Page) {
  await page.reload();
  await waitForHydration(page, page.url(), 'hydration');
}

export async function login(page: Page, url = '/') {
  // The forward-auth proxy attaches identity headers, so the portal renders
  // signed in on the first request; no click is required.
  await goto(page, url);
  await expect(page.getByText('Signed in as', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'No active access', exact: true })
  ).toBeVisible();
}

export async function loginDenied(page: Page) {
  await goto(page, '/');
  await expect(
    page.getByRole('heading', { name: 'Access denied', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Use a different account', exact: true })
  ).toBeVisible();
}

export async function generateGrant(page: Page) {
  await page
    .getByRole('button', { name: 'Generate config', exact: true })
    .click();
  const card = page.getByRole('article').first();
  await expect(card).toBeVisible();
  return card;
}

export async function currentGrant(page: Page) {
  const response = await page.request.get('/api/grants');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    grants: Array<{ id: number; name: string }>;
  };
  expect(body.grants).toHaveLength(1);
  return body.grants[0]!;
}

export async function downloadConfiguration(page: Page, card: Locator) {
  const downloading = page.waitForEvent('download');
  await card
    .getByRole('button', { name: 'Download .conf', exact: true })
    .click();
  const download = await downloading;
  expect(await download.failure()).toBeNull();
  return {
    filename: download.suggestedFilename(),
    contents: await text(await download.createReadStream()),
  };
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  // The proxy sign-out ends the mock SSO session and returns to the portal.
  await page.waitForURL(/signed-out=1/);
  await waitForHydration(page, page.url(), 'hydration');
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true })
  ).toBeVisible();
}
