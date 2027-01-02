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

  test('opens the objects of WebAdmin and of the OVN UI in their places', { tag: '@browsers' }, async ({ page, openWebAdmin }) => {
    await openWebAdmin({ place: 'autoscaling' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    const nav = (name: string) => frame.getByTestId('asg-nav').getByRole('link', { name }).click();
    await nav('Instances');
    const vm = frame.getByTestId('list-instances').locator('a[href*="#vms;search="]').first();
    const name = (await vm.getAttribute('data-testid'))!.replace('open-vm-', '');
    await vm.click();
    await expect(page).toHaveURL(new RegExp(`#vms;search=${name}$`));
    await expect(page.getByTestId('place-autoscaling')).toHaveCount(0);

    await page.evaluate(() => void (location.hash = '#autoscaling'));
    await nav('Autoscaling groups');
    await frame.getByTestId('list-groups').getByRole('link', { name: 'orders-api' }).first().click();
    await frame.getByTestId('tab-load-balancing').click();
    const lb = frame.getByTestId('list-load-balancers').getByRole('link', { name: 'api-lb' });
    const hash = (await lb.getAttribute('href'))!.replace('/ovirt-provider-ovn-ui/', '');
    expect(hash).toMatch(/^#\/load-balancers\/[0-9a-f-]{36}$/);
    await lb.click();
    await expect(page).toHaveURL(/#ovn$/);
    await expect(page.frameLocator('[data-testid="place-ovn"]').locator('body')).toHaveAttribute('data-hash', hash);
  });

  test('opens load balancers in the UI of ovirt-loadbalancing-provider when it is installed', async ({ page, openWebAdmin }) => {
    await page.route('**/ovirt-loadbalancing-ui/healthz', (r) => r.fulfill({ json: { ok: true } }));
    await openWebAdmin({ place: 'autoscaling', scenario: 'balancers' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await frame.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await frame.getByTestId('list-groups').getByRole('link', { name: 'shop' }).first().click();
    await frame.getByTestId('tab-load-balancing').click();
    const list = frame.getByTestId('list-load-balancers');
    await expect(list.getByRole('link', { name: 'HTTP-8080' })).toHaveAttribute('href', /^\/ovirt-loadbalancing-ui\/#\/load-balancers\/[0-9a-f-]{36}\/members$/);
    // the networks stay with ovirt-provider-ovn
    await expect(list.getByRole('link', { name: 'backend-v4' })).toHaveAttribute('href', /^\/ovirt-provider-ovn-ui\/#\/subnets\//);
    const lb = list.getByRole('link', { name: 'asg-shop' });
    const hash = (await lb.getAttribute('href'))!.replace('/ovirt-loadbalancing-ui/', '');
    await lb.click();
    await expect(page).toHaveURL(/#load-balancing$/);
    await expect(page.frameLocator('[data-testid="place-load-balancing"]').locator('body')).toHaveAttribute('data-hash', hash);
  });

  test('uses the WebAdmin locale', async ({ page, openWebAdmin }) => {
    await openWebAdmin({ place: 'autoscaling', locale: 'ru_RU' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await expect(frame.getByTestId('page-title')).toHaveText('Панель');
    await shot(page, S, '04-locale-ru');
  });
});
