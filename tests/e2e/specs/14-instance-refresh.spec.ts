import type { Page } from '@playwright/test';
import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '14-instance-refresh';

/** Opens the Instance refresh tab of a group from the list of groups. */
async function refreshTab(page: Page, group: string) {
  await page.getByTestId(`link-${group}`).click();
  await expect(page.getByTestId('page-title')).toHaveText(group);
  await page.getByTestId('tab-instance-refresh').click();
  await expect(page.getByTestId('list-refreshes')).toBeVisible();
}

test.describe('Instance refresh', () => {
  test('a refresh in progress: details, history, the instances it replaces', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('group-lifetime')).toHaveText('30 d');
    await expect(page.getByTestId('group-refresh')).toContainText('InProgress');
    await expect(page.getByTestId('group-refresh')).toContainText('0 %');
    await page.getByTestId('group-refresh').click();
    await expect(page.getByTestId('tab-instance-refresh')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('refresh-title')).toHaveText('Instance refresh in progress');
    await expect(page.getByTestId('refresh-desired')).toHaveText('the configuration of the group');
    await expect(page.getByTestId('refresh-rollback-config')).toHaveCount(0);
    await expect(page.getByTestId('refresh-healthy')).toHaveText('min 100 %, max 150 %: the replacement is launched and in service first');
    await expect(page.getByTestId('refresh-checkpoints')).toHaveText('none');
    await expect(page.getByTestId('refresh-details')).toContainText('1 instance(s) left to replace');
    const list = page.getByTestId('list-refreshes');
    await expect(list.getByRole('row')).toHaveCount(3);
    await expect(page.getByTestId('refresh-start')).toBeDisabled();
    await expect(page.getByTestId('refresh-cancel')).toBeEnabled();
    // no desired configuration: nothing to roll back to
    await expect(page.getByTestId('refresh-rollback')).toBeDisabled();
    await shot(page, S, '01-refresh-in-progress');

    // a refresh of the history
    await selectRow(page, 'refreshes', 'Successful');
    await expect(page.getByTestId('refresh-title')).toContainText('Instance refresh of Dec 14, 2026');
    await expect(page.getByTestId('refresh-desired')).toHaveText('web-frontend · Default (now 2)');
    await expect(page.getByTestId('refresh-rollback-config')).toHaveText('web-frontend · Version 1');
    await expect(page.getByTestId('refresh-checkpoints')).toHaveText('50 %, 100 %; wait 10 min');
    await expect(page.getByTestId('refresh-cancel')).toBeDisabled();
    await expect(page.getByTestId('refresh-rollback')).toBeDisabled();
    await shot(page, S, '02-refresh-history');

    // the VM of version 1 is to be replaced
    await page.getByTestId('tab-instances').click();
    const marked = page.getByTestId('list-group-instances').getByRole('row').filter({ has: page.getByTestId('instance-rebalance') });
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText('not current');
    await shot(page, S, '03-instance-to-replace', { hover: marked.getByTestId('instance-rebalance') });
    await marked.getByRole('link').first().click();
    await expect(page.getByTestId('instance-rebalance-since')).toHaveText(/^Dec 20, 2026, 1:41\sPM$/);
  });

  test('start a refresh: validation, a new version, auto rollback; the group is locked', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await refreshTab(page, 'batch-workers');
    await expect(page.getByTestId('refresh-none-active')).toBeVisible();
    await expect(page.getByTestId('list-refreshes').getByRole('row')).toHaveCount(3);
    await shot(page, S, '04-history-only');

    await page.getByTestId('refresh-start').click();
    const d = dialog(page, 'refresh');
    await expect(d.locator('#refresh-min-healthy')).toHaveValue('90');
    await expect(d.locator('#refresh-max-healthy')).toHaveValue('100');
    await expect(d.locator('#refresh-warmup')).toHaveValue('300');
    await expectHelp(
      page,
      'refresh-max-healthy',
      'Old instances leave first, keeping 90 % of the desired capacity in service. Proposed: 90 / 100 (the group has no instance maintenance policy).',
    );
    await expect(d.locator('#refresh-auto-rollback')).toBeDisabled();
    await expectHelp(page, 'refresh-change', 'The instances are replaced with what the group launches now: batch-workers · Version 1.');
    await expect(d.locator('#refresh-delay')).toHaveCount(0);

    await d.locator('#refresh-min-healthy').fill('100');
    await expect(d).toContainText('Min and max cannot both be 100: nothing could be replaced');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#refresh-max-healthy').fill('150');
    await expectHelp(page, 'refresh-max-healthy', 'New instances are launched first, up to 150 % of the desired capacity.');
    await d.locator('#refresh-warmup').fill('9000');
    await expect(d).toContainText('From 0 to 7200');
    await d.locator('#refresh-warmup').fill('120');
    await d.locator('#refresh-checkpoints').fill('50, 90');
    await expect(d).toContainText('Ascending whole numbers from 1 to 100, the last one 100');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#refresh-checkpoints').fill('50, 100');
    await d.locator('#refresh-delay').fill('600');
    await expectHelp(page, 'refresh-delay', 'The refresh waits 10 min at each checkpoint');

    await d.locator('#refresh-change').check();
    await selectByText(d.locator('#refresh-version'), 'Version 2');
    await d.locator('#refresh-auto-rollback').check();
    await d.locator('#refresh-protected-wait').check();
    await shot(page, S, '05-start-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Instance refresh of batch-workers started');
    await expect(page.getByTestId('refresh-title')).toHaveText('Instance refresh in progress');
    await expect(page.getByTestId('refresh-details')).toContainText('not yet: the controller picks it up on its next cycle');
    await expect(page.getByTestId('refresh-desired')).toHaveText('batch-workers · Version 2');
    await expect(page.getByTestId('refresh-rollback-config')).toHaveText('batch-workers · Version 1');
    await expect(page.getByTestId('refresh-start')).toBeDisabled();
    await shot(page, S, '06-refresh-pending');

    const st = await mockState(token);
    const batch = st.groups.find((g) => g.name === 'batch-workers')!;
    expect(batch.launch_template_version).toBe('2');
    const started = st.instanceRefreshes.find((r) => r.autoscaling_group_id === batch.id && r.status === 'Pending')!;
    expect(started.preferences).toEqual({
      min_healthy_percentage: 100,
      max_healthy_percentage: 150,
      instance_warmup: 120,
      skip_matching: false,
      checkpoint_percentages: [50, 100],
      checkpoint_delay: 600,
      auto_rollback: true,
      scale_in_protected_instances: 'Wait',
    });

    // the launch template of the group cannot change until the refresh ends
    await page.getByTestId('tab-general').click();
    await expect(page.getByTestId('group-refresh')).toContainText('Pending');
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await selectRow(page, 'groups', /^batch-workers/);
    await page.getByTestId('action-edit').click();
    const g = dialog(page, 'group');
    await expect(g.locator('#group-lt')).toBeDisabled();
    await expect(g.locator('#group-version')).toBeDisabled();
    await expect(g.getByTestId('warning-refresh-locked')).toHaveText(
      'An instance refresh is in progress: the launch template cannot change until it ends (cancel or roll it back).',
    );
    await shot(page, S, '07-group-locked');
  });

  test('roll back a refresh: the group launches its previous version again', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await refreshTab(page, 'batch-workers');
    await page.getByTestId('refresh-start').click();
    const d = dialog(page, 'refresh');
    await d.locator('#refresh-change').check();
    await selectByText(d.locator('#refresh-version'), 'Version 2');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();

    await page.getByTestId('refresh-rollback').click();
    const c = dialog(page, 'refresh-rollback');
    await expect(c.getByTestId('refresh-confirm-text')).toHaveText(
      'The group gets batch-workers · Version 1 back, and its instances of the new version are replaced back in batches.',
    );
    await shot(page, S, '08-rollback-confirm');
    await c.getByTestId('dialog-ok').click();
    await expect(c).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Rolling back the instance refresh');
    await expect(page.getByTestId('refresh-details').locator('[data-refresh-status]')).toHaveAttribute('data-refresh-status', 'RollbackInProgress');
    await expect(page.getByTestId('refresh-reason')).toHaveText('Rollback requested via the API');
    await expect(page.getByTestId('refresh-cancel')).toBeDisabled();
    await expect(page.getByTestId('refresh-rollback')).toBeDisabled();
    expect((await mockState(token)).groups.find((g) => g.name === 'batch-workers')!.launch_template_version).toBe('1');
  });

  test('cancel the refresh in progress: Cancelling until its replacements end', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await refreshTab(page, 'web-frontend');
    await page.getByTestId('refresh-cancel').click();
    const c = dialog(page, 'refresh-cancel');
    await expect(c.getByTestId('refresh-confirm-text')).toContainText('No more instances are replaced');
    await c.getByTestId('dialog-ok').click();
    await expect(c).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Instance refresh cancelled');
    await expect(page.getByTestId('refresh-reason')).toHaveText('Cancelled via the API: waiting for the replacements in progress');
    await expect(page.getByTestId('refresh-cancel')).toBeDisabled();
    // still active: a new one waits until it ends
    await expect(page.getByTestId('refresh-start')).toBeDisabled();
    await shot(page, S, '09-cancelling');
    const web = (await mockState(token)).groups.find((g) => g.name === 'web-frontend')!;
    expect((await mockState(token)).instanceRefreshes.find((r) => r.autoscaling_group_id === web.id && r.status === 'Cancelling')).toBeTruthy();
  });

  test('maximum instance lifetime of a group', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', /^k8s-workers/);
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.locator('#group-lifetime')).not.toBeChecked();
    await expect(d.locator('#group-lifetime-days')).toHaveCount(0);
    await d.locator('#group-lifetime').check();
    await expect(d.locator('#group-lifetime-days')).toHaveValue('30');
    await d.locator('#group-lifetime-days').fill('400');
    await expect(d).toContainText('From 1 to 365');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#group-lifetime-days').fill('14');
    await d.locator('#group-lifetime').scrollIntoViewIfNeeded();
    await shot(page, S, '10-group-lifetime');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    expect((await mockState(token)).groups.find((g) => g.name === 'k8s-workers')!.max_instance_lifetime).toBe(14 * 86400);
    await page.getByTestId('link-k8s-workers').click();
    await expect(page.getByTestId('group-lifetime')).toHaveText('14 d');
    await expect(page.getByTestId('group-refresh')).toHaveCount(0);

    // unchecked: no limit (null)
    await page.getByTestId('action-edit').click();
    await d.locator('#group-lifetime').uncheck();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('group-lifetime')).toHaveText('none');
    expect((await mockState(token)).groups.find((g) => g.name === 'k8s-workers')!.max_instance_lifetime).toBeNull();
  });

  test('a group without refreshes', async ({ page, openApp }) => {
    await openApp('/groups');
    await refreshTab(page, 'k8s-workers');
    await expect(page.getByTestId('list-refreshes')).toContainText('No instance refreshes');
    await expect(page.getByTestId('refresh-title')).toHaveCount(0);
    await expect(page.getByTestId('refresh-cancel')).toBeDisabled();
    await shot(page, S, '11-no-refreshes');
  });

  test('Russian', async ({ page, openApp }) => {
    await openApp('/groups', { locale: 'ru_RU' });
    await refreshTab(page, 'web-frontend');
    await expect(page.getByTestId('refresh-title')).toHaveText('Идёт обновление инстансов');
    await shot(page, S, '12-refresh-ru');
    await page.getByTestId('tab-general').click();
    await page.getByTestId('action-edit').click();
    await expect(dialog(page, 'group').getByTestId('warning-refresh-locked')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Группы автомасштабирования' }).click();
    await refreshTab(page, 'batch-workers');
    await page.getByTestId('refresh-start').click();
    await dialog(page, 'refresh').locator('#refresh-change').check();
    await shot(page, S, '13-start-dialog-ru');
  });
});
