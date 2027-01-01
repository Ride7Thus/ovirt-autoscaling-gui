import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '17-suspended-processes';

test.describe('Suspended processes of a group', () => {
  test('suspend the replacement: an unhealthy instance stays; resume', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    const processes = async () => (await mockState(token)).groups.find((x) => x.name === 'web-frontend')!.suspended_processes;
    await expect(page.getByTestId('suspended-web-frontend')).toHaveCount(0);
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-processes').click();
    const d = dialog(page, 'processes');
    await expect(d.locator('#process-ReplaceUnhealthy')).not.toBeChecked();
    await expect(d.locator('#process-HealthCheck')).not.toBeChecked();
    await expect(d.locator('#processes-reason')).toHaveCount(0);
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await expectHelp(page, 'process-ReplaceUnhealthy', 'An unhealthy instance stays in service instead of being replaced');
    await expectHelp(page, 'process-HealthCheck', 'The instances are not checked');
    await d.locator('#process-ReplaceUnhealthy').check();
    await d.locator('#processes-reason').fill('Maintenance of the storage');
    await shot(page, S, '01-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Suspended processes of web-frontend saved');
    expect(await processes()).toEqual([{ process: 'ReplaceUnhealthy', reason: 'Maintenance of the storage', suspended_at: expect.any(String) }]);
    await shot(page, S, '02-groups', { hover: page.getByTestId('suspended-web-frontend') });

    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('group-suspended')).toContainText('Replacement of unhealthy instances: Maintenance of the storage since ');
    await shot(page, S, '03-general');

    // an instance set unhealthy is kept
    await page.getByTestId('tab-instances').click();
    const list = page.getByTestId('list-group-instances');
    await selectRow(page, 'group-instances', /InService(?!:)/);
    await page.getByTestId('action-health').click();
    const h = dialog(page, 'health');
    await expect(h.getByTestId('health-suspended')).toContainText('The replacement of unhealthy instances is suspended in this group');
    await shot(page, S, '04-set-unhealthy');
    await h.locator('#health-grace').uncheck();
    await h.getByTestId('dialog-ok').click();
    await expect(h).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('it stays until the replacement is resumed');
    await list.getByTestId('instance-unhealthy').hover();
    await expect(page.getByRole('tooltip')).toContainText('The instance stays: the replacement of unhealthy instances is suspended.');
    await shot(page, S, '05-instance-kept', { hover: list.getByTestId('instance-unhealthy') });
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Dashboard' }).click();
    await expect(page.getByTestId('dash-attention')).toContainText('unhealthy, not replaced while that is suspended (Set via the API)');

    // the health checks too, then all goes on
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('action-processes').click();
    await expect(d.locator('#process-ReplaceUnhealthy')).toBeChecked();
    await expect(d.locator('#processes-reason')).toHaveValue('Maintenance of the storage');
    await d.locator('#process-HealthCheck').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('group-suspended')).toContainText('Health checks: Maintenance of the storage');
    expect((await processes()).map((p) => p.process)).toEqual(['HealthCheck', 'ReplaceUnhealthy']);
    await page.getByTestId('action-processes').click();
    await d.locator('#process-HealthCheck').uncheck();
    await d.locator('#process-ReplaceUnhealthy').uncheck();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('All processes of web-frontend are running again');
    await expect(page.getByTestId('group-suspended')).toHaveText('none');
    expect(await processes()).toEqual([]);
  });

  test('a new group that keeps its unhealthy instances', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await d.locator('#group-name').fill('masters');
    await selectByText(d.locator('#group-lt'), 'k8s-node');
    await d.locator('#group-profile').selectOption({ index: 1 });
    await d.locator('#group-naming').fill('master');
    await expect(d.locator('#group-keep-unhealthy')).not.toBeChecked();
    await expect(d.locator('#group-keep-reason')).toHaveCount(0);
    await expectHelp(page, 'group-keep-unhealthy', 'such as control plane nodes with etcd');
    await d.locator('#group-keep-unhealthy').check();
    await d.locator('#group-keep-reason').fill('etcd');
    await shot(page, S, '06-new-group');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('group-suspended')).toContainText('Replacement of unhealthy instances: etcd');
    const g = (await mockState(token)).groups.find((x) => x.name === 'masters')!;
    expect(g.suspended_processes).toEqual([{ process: 'ReplaceUnhealthy', reason: 'etcd', suspended_at: expect.any(String) }]);

    // later it is changed in the dialog of the processes only
    await page.getByTestId('action-edit').click();
    await expect(d.locator('#group-name')).toHaveValue('masters');
    await expect(d.locator('#group-keep-unhealthy')).toHaveCount(0);
  });
});
