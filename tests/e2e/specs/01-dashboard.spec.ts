import { expect, shot, test } from '../helpers/fixtures';

const S = '01-dashboard';

test.describe('Dashboard', () => {
  test('tiles, what needs attention and the groups', async ({ page, openApp }) => {
    await openApp('/dashboard');
    await expect(page.getByTestId('page-title')).toHaveText('Dashboard');
    await expect(page.getByTestId('tile-groups')).toContainText('4');
    // an instance under the termination notice no longer counts: it is terminating
    await expect(page.getByTestId('tile-instances')).toContainText('12');
    await expect(page.getByTestId('tile-instances')).toContainText('Terminating: 3');
    await expect(page.getByTestId('tile-capacity-value')).toContainText('7 / 9');
    await expect(page.getByTestId('tile-controller')).toContainText('Healthy');
    const attention = page.getByTestId('dash-attention');
    await expect(attention).toContainText('batch-workers: 2 of 4 in service (1 pending)');
    await expect(attention).toContainText('failed (failed)');
    await expect(attention).toContainText('legacy-api: being deleted, 1 instance(s) left');
    await expect(page.getByTestId('app-version')).toHaveText('UI 0.1.0-test · 1a2b3c4 · 2026-12-20 10:00');
    await expect(page.getByTestId('list-dash-groups').getByRole('row')).toHaveCount(5);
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
