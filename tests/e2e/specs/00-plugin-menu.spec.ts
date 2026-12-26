import { expect, shot, test } from '../helpers/fixtures';

const S = '00-plugin-menu';

test.describe('WebAdmin integration: Compute -> Autoscaling', () => {
  test('adds Autoscaling as the last item of Compute and opens the UI with the SSO token', { tag: '@browsers' }, async ({ page, openWebAdmin }) => {
    await openWebAdmin();
    expect(await page.evaluate(() => (window as any).__harness.errors)).toEqual([]);

    await page.getByTestId('menu-compute').click();
    const items = page.getByTestId('compute-flyout').locator('a');
    await expect(items).toHaveCount(7);
    await expect(items.last()).toHaveText('Autoscaling');
    await expect(items.first()).toHaveText('Virtual Machines');
    await shot(page, S, '01-compute-menu-with-autoscaling');

    await page.getByTestId('menu-autoscaling').click();
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await expect(frame.getByTestId('page-title')).toHaveText('Dashboard');
    await expect(frame.getByTestId('logout')).toHaveCount(0);
    await expect(frame.getByTestId('tile-groups')).toContainText('5');
    await expect(page).toHaveURL(/#autoscaling$/);
    await shot(page, S, '02-autoscaling-place-opened');

    const msgs = await page.evaluate(() => (window as any).__harness.messages);
    expect(msgs.some((m: any) => m.type === 'autoscaling-ui:ready' && m.allowed)).toBe(true);
  });

  test('opens directly by history token #autoscaling', async ({ page, openWebAdmin }) => {
    await openWebAdmin({ place: 'autoscaling' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await frame.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await expect(frame.getByTestId('page-title')).toHaveText('Autoscaling groups');
    await expect(frame.getByTestId('list-groups')).toContainText('web-frontend');
    await shot(page, S, '03-groups-embedded');
  });

  test('uses the WebAdmin locale', async ({ page, openWebAdmin }) => {
    await openWebAdmin({ place: 'autoscaling', locale: 'ru_RU' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await expect(frame.getByTestId('page-title')).toHaveText('Панель');
    await shot(page, S, '04-locale-ru');
  });
});
