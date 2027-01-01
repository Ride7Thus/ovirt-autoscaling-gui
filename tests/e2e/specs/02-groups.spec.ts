import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '02-groups';

test.describe('Autoscaling groups', () => {
  test('list and search', async ({ page, openApp }) => {
    await openApp('/groups');
    const list = page.getByTestId('list-groups');
    await expect(list.getByRole('row')).toHaveCount(6);
    const web = list.getByRole('row').filter({ hasText: 'web-frontend' });
    await expect(web).toContainText('web-frontend Default (now 2)');
    await expect(list.getByRole('row').filter({ hasText: 'batch-workers' })).toContainText('Version 1');
    await expect(web).toContainText('64 vCPU · 256 GiB');
    await expect(page.getByTestId('capacity-batch-workers')).toContainText('2 / 4');
    // orders-api launches the legacy-api template: match the group name at the start of the row
    await expect(list.getByRole('row').filter({ hasText: /^legacy-api/ })).toContainText('Deleting');
    await shot(page, S, '01-list');
    await page.getByTestId('search').locator('input').fill('env=prod');
    await expect(list.getByRole('row')).toHaveCount(2);
    await shot(page, S, '02-list-search');
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'empty' });
    await expect(page.getByTestId('empty-state')).toContainText('No autoscaling groups');
    await shot(page, S, '03-list-empty');
  });

  test('create a group', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await expect(d).toBeVisible();
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '04-new-dialog');

    await d.locator('#group-name').fill('api-backend');
    await expect(d.locator('#group-version')).toBeDisabled();
    await selectByText(d.locator('#group-lt'), 'web-frontend');
    await expect(d.locator('#group-version')).toHaveValue('$Default');
    await expect(d.locator('#group-version option')).toHaveText(['Default (now 2)', 'Latest (now 3)', 'Version 3 — whoami page', 'Version 2 — More memory, spread over hosts', 'Version 1 — First version']);
    await d.locator('#group-version').selectOption('$Latest');
    await selectByText(d.locator('#group-profile'), '16 vCPU');
    await d.locator('#group-naming').fill('api');
    await d.locator('#group-min').fill('3');
    await d.locator('#group-max').fill('2');
    await expect(d.getByTestId('error-max')).toHaveText('Not less than the min size');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '05-new-dialog-validation');

    await d.locator('#group-max').fill('8');
    await d.locator('#group-desired').fill('3');
    await d.locator('#group-mode-metrics').check();
    // tags: a row per tag, + adds a row, − removes it
    await d.getByTestId('tag-add').click();
    await d.locator('#tag-key-0').fill('team');
    await d.locator('#tag-value-0').fill('api');
    await d.getByTestId('tag-add').click();
    await d.locator('#tag-key-1').fill('team');
    await d.locator('#tag-value-1').fill('backend');
    await expect(d.getByTestId('error-tags')).toHaveText('The key team is used twice');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.getByTestId('tag-add').click();
    await d.locator('#tag-key-2').fill('env');
    await d.locator('#tag-value-2').fill('prod');
    await shot(page, S, '06-new-dialog-tags-duplicate');
    await d.getByTestId('tag-remove-1').click();
    await expect(d.getByTestId('tag-editor').locator('input')).toHaveCount(4);
    await expect(d.locator('#tag-key-1')).toHaveValue('env');
    await expectHelp(page, 'group-naming', 'VM names: api-3f9a2c');
    await expect(d.getByTestId('dialog-ok')).toBeEnabled();
    await shot(page, S, '06-new-dialog-tags-filled');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();

    await expect(page.getByTestId('page-title')).toHaveText('api-backend');
    await expect(page.getByTestId('toasts')).toContainText('Group api-backend created');
    const g = (await mockState(token)).groups.find((x) => x.name === 'api-backend')!;
    const lt = (await mockState(token)).launchTemplates.find((x) => x.name === 'web-frontend')!;
    expect(g).toMatchObject({ min_size: 3, max_size: 8, desired_capacity: 3, scaling_mode: 'metrics', tags: { team: 'api', env: 'prod' }, launch_template_id: lt.id, launch_template_version: '$Latest' });
  });

  test('service error in the dialog', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'asg:create_group', 422, 'Template 0b6a… is not in a cluster of the profile');
    await openApp('/groups', { token });
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await d.locator('#group-name').fill('broken');
    await selectByText(d.locator('#group-lt'), 'batch-workers');
    await selectByText(d.locator('#group-profile'), '8 vCPU');
    await d.locator('#group-naming').fill('broken');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('is not in a cluster of the profile');
    await expect(d.getByTestId('dialog-error')).toContainText('422');
    await shot(page, S, '07-new-service-error');
  });

  test('group names are unique', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await d.locator('#group-name').fill('web-frontend');
    await expect(d.getByTestId('error-name')).toHaveText('Another group has this name');
    await d.locator('#group-name').fill('legacy-api');
    await expect(d.getByTestId('error-name')).toContainText('A group being deleted has this name');
    await selectByText(d.locator('#group-lt'), 'batch-workers');
    await selectByText(d.locator('#group-profile'), '8 vCPU');
    await d.locator('#group-naming').fill('dup');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '09-name-taken');
    await d.getByTestId('dialog-cancel').click();

    // its own name is fine; a name another session took meanwhile ends in 409
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    await expect(d.getByTestId('error-name')).toHaveCount(0);
    await d.locator('#group-name').fill('batch-v2');
    await injectFault(token, 'asg:update_group', 409, 'An autoscaling group named batch-v2 exists');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('An autoscaling group named batch-v2 exists');
    await expect(d.getByTestId('dialog-error')).toContainText('409');
  });

  test('edit sends only what changed', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.locator('#group-lt')).toHaveValue(/.+/);
    await expect(d.locator('#group-version')).toHaveValue('1');
    await expect(d.locator('#group-mode-manual')).toBeChecked();
    await expect(d.getByTestId('tag-editor').locator('input')).toHaveCount(0);
    await shot(page, S, '08-edit-dialog');
    await d.locator('#group-version').selectOption('2');
    await d.getByTestId('tag-add').click();
    await d.locator('#tag-key-0').fill('owner');
    await d.locator('#tag-value-0').fill('data-team');
    // an empty row is ignored
    await d.getByTestId('tag-add').click();
    await d.locator('#group-max').fill('12');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Group batch-workers updated');
    const g = (await mockState(token)).groups.find((x) => x.name === 'batch-workers')!;
    expect(g).toMatchObject({ launch_template_version: '2', max_size: 12, desired_capacity: 4, tags: { owner: 'data-team' } });
  });

  test('set desired capacity: cooldown refused, then set', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-capacity').click();
    const d = dialog(page, 'capacity');
    await expect(d.locator('#capacity-desired input')).toHaveValue('3');
    await d.getByRole('button', { name: 'Plus' }).click();
    await d.getByRole('button', { name: 'Plus' }).click();
    await expect(d.getByTestId('capacity-change')).toContainText('The controller will add 2 instance(s).');
    await d.locator('#capacity-cooldown').check();
    await shot(page, S, '09-capacity-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('cooldown');
    await shot(page, S, '10-capacity-cooldown-refused');
    await d.locator('#capacity-cooldown').uncheck();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Desired capacity of web-frontend set to 5');
    expect((await mockState(token)).groups.find((x) => x.name === 'web-frontend')!.desired_capacity).toBe(5);
  });

  test('remove', async ({ page, openApp }) => {
    await openApp('/groups');
    await selectRow(page, 'groups', 'k8s-workers');
    await page.getByTestId('action-remove').click();
    const d = dialog(page, 'remove-group');
    await expect(d).toContainText('The controller deletes the 3 VM(s) of the group');
    await shot(page, S, '11-remove-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('list-groups').getByRole('row').filter({ hasText: 'k8s-workers' })).toContainText('Deleting');
    await expect(page.getByTestId('action-edit')).toBeDisabled();
  });

  test('a group being deleted cannot be removed again', async ({ page, openApp }) => {
    await openApp('/groups');
    await selectRow(page, 'groups', /^legacy-api/);
    await expect(page.getByTestId('action-capacity')).toBeDisabled();
    await page.getByTestId('action-remove').click();
    const d = dialog(page, 'remove-group');
    await expect(d.getByTestId('remove-blocked')).toContainText('already being deleted');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '12-remove-blocked');
  });
});
