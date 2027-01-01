import { dialog, expect, expectHelp, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '03-group-details';

test.describe('Group details', () => {
  test('general', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('page-title')).toHaveText('web-frontend');
    const fields = page.getByTestId('fields');
    await expect(page.getByTestId('group-lt')).toHaveText('web-frontend');
    await expect(page.getByTestId('group-version')).toHaveText('Default (now 2)');
    await expect(page.getByTestId('group-size')).toHaveText('4 vCPU · 8 GiB');
    await expect(fields).toContainText('web-template');
    await expect(fields).toContainText('64 vCPU · 256 GiB');
    await expect(fields).toContainText('2 / 3 / 10');
    await expect(fields).toContainText('team=web');
    await expect(page.getByTestId('tab-instances')).toContainText('Instances (4)');
    await expect(page.getByTestId('tab-lifecycle-hooks')).toContainText('Lifecycle hooks (2)');
    await expect(page.getByTestId('tab-notifications')).toContainText('Notifications (2)');
    await expect(page.getByTestId('tab-policies')).toContainText('Scaling policies (3)');
    await shot(page, S, '01-general');
  });

  test('a group being deleted', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-legacy-api').click();
    await expect(page.getByTestId('group-deleting')).toContainText('removes its 1 instance(s)');
    await expect(page.getByTestId('action-edit')).toBeDisabled();
    await shot(page, S, '02-general-deleting');
  });

  test('instances of the group; terminate one', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('link-batch-workers').click();
    await page.getByTestId('tab-instances').click();
    const list = page.getByTestId('list-group-instances');
    await expect(list.getByRole('row')).toHaveCount(5);
    await expect(list.getByRole('row').filter({ hasText: 'Failed' })).toHaveCount(1);
    await expect(list.getByRole('row').filter({ hasText: 'Pending' })).toContainText('image_locked');
    // the group launches version 1: every instance has the current version
    await expect(list.getByTestId('instance-version-1')).toHaveCount(4);
    await expect(list).not.toContainText('not current');
    await shot(page, S, '03-instances');

    await selectRow(page, 'group-instances', 'Failed');
    await page.getByTestId('action-terminate').click();
    const d = dialog(page, 'terminate');
    await d.locator('#terminate-force').check();
    await expect(d.getByTestId('terminate-replacement')).toBeVisible();
    await shot(page, S, '04-terminate-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(list.getByRole('row').filter({ hasText: 'requested, force' })).toHaveCount(1);    const st = await mockState(token);
    expect(st.instances.filter((i) => i.termination_requested === 'immediate')).toHaveLength(2);
  });

  test('actions from the details page', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-k8s-workers').click();
    await page.getByTestId('action-capacity').click();
    const d = dialog(page, 'capacity');
    await expectHelp(page, 'capacity-desired', 'Now 2 desired, 2 in service; allowed 1 .. 6.');
    await d.getByRole('button', { name: 'Minus' }).click();
    await expect(d.getByTestId('capacity-change')).toContainText('The controller will remove 1 instance(s).');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('fields')).toContainText('1 / 1 / 6');

    await page.getByTestId('action-edit').click();
    const e = dialog(page, 'group');
    await expect(e.locator('#group-k8s')).toHaveCount(0);
    await expect(e.locator('#group-lt')).toHaveValue(/.+/);
    await expect(e.locator('#group-version')).toHaveValue('$Latest');
    await expect(e.locator('#tag-key-0')).toHaveValue('kubernetes.io/cluster');
    await expect(e.locator('#tag-value-0')).toHaveValue('staging');
    await shot(page, S, '05-edit-k8s-group');
    await e.getByTestId('dialog-cancel').click();

    await page.getByTestId('action-remove').click();
    await dialog(page, 'remove-group').getByTestId('dialog-ok').click();
    await expect(page.getByTestId('page-title')).toHaveText('Autoscaling groups');
  });

  test('unknown group', async ({ page, openApp }) => {
    await openApp('/groups/00000000-0000-4000-8000-000000000000');
    await expect(page.getByTestId('error-alert')).toContainText('Not found');
    await shot(page, S, '06-not-found');
  });
});
