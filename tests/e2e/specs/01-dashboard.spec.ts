import { expect, shot, test } from '../helpers/fixtures';

const S = '01-dashboard';

test.describe('Dashboard', () => {
  test('tiles, what needs attention and the groups', async ({ page, openApp }) => {
    await openApp('/dashboard');
    await expect(page.getByTestId('page-title')).toHaveText('Dashboard');
    await expect(page.getByTestId('tile-groups')).toContainText('5');
    // an instance under the termination notice no longer counts: it is terminating
    await expect(page.getByTestId('tile-instances')).toContainText('16');
    await expect(page.getByTestId('tile-instances')).toContainText('Terminating: 3');
    await expect(page.getByTestId('tile-instances')).toContainText('Standby: 1');
    // an unhealthy instance still serves until its replacement is in service
    await expect(page.getByTestId('tile-capacity-value')).toContainText('9 / 11');
    await expect(page.getByTestId('tile-controller')).toContainText('Healthy');
    const attention = page.getByTestId('dash-attention');
    await expect(attention).toContainText('batch-workers: 2 of 4 in service (1 pending)');
    await expect(attention).toContainText('failed (failed)');
    await expect(attention).toContainText('legacy-api: being deleted, 1 instance(s) left');
    await expect(attention).toContainText('unhealthy, being replaced (The health monitor of load balancer pool');
    // the pool of the reason by its name, a link to its members in the OVN UI
    await expect(attention.getByRole('link', { name: 'api-pool' })).toHaveAttribute('href', /^\/ovirt-provider-ovn-ui\/#\/load-balancers\/[0-9a-f-]{36}\/members$/);
    await expect(page.getByTestId('app-version')).toHaveText(/^UI 0\.1\.0-test · 1a2b3c4 · Dec 20, 2026, 10:00\sAM$/);
    await expect(page.getByTestId('list-dash-groups').getByRole('row')).toHaveCount(6);
    // the last activities of all groups, the newest first
    const events = page.getByTestId('dash-events').getByRole('listitem');
    await expect(events.first()).toBeVisible();
    const groups = await events.locator('a[href$="/activity"]').allInnerTexts();
    expect(new Set(groups).size).toBeGreaterThan(1);
    await shot(page, S, '01-dashboard');
  });

  test('capacity tooltip', async ({ page, openApp }) => {
    await openApp('/dashboard');
    await expect(page.getByTestId('list-dash-groups')).toContainText('web-frontend');
    await shot(page, S, '02-capacity-tooltip', { hover: page.getByTestId('tile-capacity-value') });
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/dashboard', { scenario: 'empty' });
    await expect(page.getByTestId('tile-groups')).toContainText('0');
    await expect(page.getByTestId('dash-attention')).toContainText('All groups are at their desired capacity.');
    await shot(page, S, '03-dashboard-empty');
  });
});
