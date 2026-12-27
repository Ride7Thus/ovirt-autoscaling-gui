import { dialog, expect, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '04-policies';

test.describe('Scaling policies', () => {
  test('list', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-policies').click();
    const list = page.getByTestId('list-policies');
    await expect(list.getByRole('row')).toHaveCount(4);
    await expect(list.getByRole('row').nth(1)).toContainText('+2 instance(s)');
    await expect(page.getByTestId('policies-manual')).toHaveCount(0);
    await shot(page, S, '01-list');
  });

  test('a group in the manual mode', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-batch-workers').click();
    await page.getByTestId('tab-policies').click();
    await expect(page.getByTestId('policies-manual')).toBeVisible();
    await expect(page.getByTestId('empty-state')).toContainText('No scaling policies');
    await shot(page, S, '02-manual-mode-empty');
  });

  test('create, edit and remove', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('link-k8s-workers').click();
    await page.getByTestId('tab-policies').click();
    await page.getByTestId('policy-new').click();
    const d = dialog(page, 'policy');
    await d.locator('#policy-metric').selectOption('ram');
    await d.locator('#policy-op').selectOption('>');
    await d.locator('#policy-threshold').fill('150');
    await expect(d.getByTestId('error-threshold')).toBeVisible();
    await shot(page, S, '03-new-dialog-validation');
    await d.locator('#policy-threshold').fill('80');
    await d.locator('#policy-period').fill('5');
    await d.locator('#policy-adjust').fill('2');
    await expect(d.getByTestId('policy-summary')).toContainText('When Memory usage > 80 % for 5 min: +2 instance(s)');
    await shot(page, S, '04-new-dialog-filled');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Policy "Memory usage > 80 % for 5 min" created');
    const list = page.getByTestId('list-policies');
    await expect(list.getByRole('row')).toHaveCount(2);

    await selectRow(page, 'policies', 'Memory usage');
    await page.getByTestId('policy-edit').click();
    const e = dialog(page, 'policy');
    await expect(e.locator('#policy-threshold')).toHaveValue('80');
    await e.locator('#policy-threshold').fill('70');
    await e.getByTestId('dialog-ok').click();
    await expect(e).toBeHidden();
    await expect(list.getByRole('row').filter({ hasText: 'Memory usage' })).toContainText('70 %');

    await selectRow(page, 'policies', 'Memory usage');
    await page.getByTestId('policy-remove').click();
    const r = dialog(page, 'remove-policy');
    await expect(r).toContainText('Memory usage > 70 % for 5 min');
    await shot(page, S, '05-remove-dialog');
    await r.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('empty-state')).toContainText('No scaling policies');
    expect((await mockState(token)).policies).toHaveLength(3);
  });

  test('DWH metrics: the period is at least 2 minutes', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'dwh' });
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-policies').click();
    await page.getByTestId('policy-new').click();
    const d = dialog(page, 'policy');
    await d.locator('#policy-period').fill('1');
    await expect(d.getByTestId('error-period')).toHaveText('At least 2 min');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await expect(d.locator('#policy-metric option')).toHaveText(['CPU usage', 'Memory usage']);
    await shot(page, S, '06-dwh-period');
    await d.locator('#policy-period').fill('2');
    await expect(d.getByTestId('dialog-ok')).toBeEnabled();
  });
});
