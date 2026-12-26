import { dialog, expect, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '05-instances';

test.describe('Instances', () => {
  test('list and search', async ({ page, openApp }) => {
    await openApp('/instances');
    const list = page.getByTestId('list-instances');
    await expect(list.getByRole('row')).toHaveCount(12);
    await expect(list.getByRole('row').filter({ hasText: 'drain' })).toContainText('k8s-workers');
    await expect(list.getByRole('row').filter({ hasText: 'Terminating' })).toHaveCount(2);
    // web-frontend launches version 2 now; one of its VMs still runs version 1
    const old = list.getByRole('row').filter({ hasText: 'not current' });
    await expect(old).toHaveCount(1);
    await expect(old).toContainText('web-frontend Version 1');
    await shot(page, S, '01-list');
    await page.getByTestId('search').locator('input').fill('host-04');
    await expect(list.getByRole('row')).toHaveCount(4);
    await shot(page, S, '02-list-search');
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/instances', { scenario: 'empty' });
    await expect(page.getByTestId('empty-state')).toContainText('No instances');
    await shot(page, S, '03-list-empty');
  });

  test('terminate with drain and decrement', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    await selectRow(page, 'instances', /web-.*InService|InService.*web-/);
    await page.getByTestId('action-terminate').click();
    const d = dialog(page, 'terminate');
    await expect(d.locator('#terminate-drain')).toBeChecked();
    await d.locator('#terminate-decrement').check();
    await expect(d).toContainText('Desired capacity of web-frontend: 3 → 2.');
    await expect(d.getByTestId('terminate-replacement')).toHaveCount(0);
    await shot(page, S, '04-terminate-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is being terminated');
    await expect(page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'drain' })).toHaveCount(2);
    const st = await mockState(token);
    expect(st.groups.find((g) => g.name === 'web-frontend')!.desired_capacity).toBe(2);
    await shot(page, S, '05-terminating');
  });

  test('a terminating instance cannot be terminated again', async ({ page, openApp }) => {
    await openApp('/instances');
    await selectRow(page, 'instances', 'Terminating');
    await expect(page.getByTestId('action-terminate')).toBeDisabled();
  });

  test('details', async ({ page, openApp }) => {
    await openApp('/instances');
    const row = page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Pending' });
    await row.getByRole('link').first().click();
    await expect(page.getByTestId('page-title')).toHaveText(/^batch-/);
    const fields = page.getByTestId('fields');
    await expect(fields).toContainText('image_locked');
    await expect(fields).toContainText('batch-workers');
    await shot(page, S, '06-details');
    await page.getByTestId('action-terminate').click();
    await expect(dialog(page, 'terminate')).toBeVisible();
    await shot(page, S, '07-details-terminate');
  });
});
