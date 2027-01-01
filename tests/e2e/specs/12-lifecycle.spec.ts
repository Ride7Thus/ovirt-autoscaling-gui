import type { Page } from '@playwright/test';
import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState } from '../helpers/mock';

const S = '12-lifecycle';

/** Opens a tab of web-frontend (or another group) from the list of groups. */
async function groupTab(page: Page, tab: string, group = 'web-frontend') {
  await page.getByTestId(`link-${group}`).click();
  await expect(page.getByTestId('page-title')).toHaveText(group);
  await page.getByTestId(`tab-${tab}`).click();
}

test.describe('Lifecycle', () => {
  test('termination notice: the countdown to the termination time', async ({ page, openApp }) => {
    await openApp('/instances');
    const row = page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Termination notice' });
    await expect(row).toContainText('in 1:35');
    await row.getByRole('link').first().click();
    const time = page.getByTestId('instance-termination-time');
    await expect(time).toContainText('in 1:35');
    // nothing more to do with it: it is leaving
    await expect(page.getByTestId('action-terminate')).toBeDisabled();
    await expect(page.getByTestId('action-detach')).toBeDisabled();
    await expect(page.getByTestId('action-protection')).toBeDisabled();
    await shot(page, S, '01-notice-details');
    await page.clock.setFixedTime('2026-12-20T14:01:00Z');
    await expect(time).toContainText('in 0:35');
    await page.clock.setFixedTime('2026-12-20T14:02:00Z');
    await expect(time).toContainText('now');
  });

  test('scale-in protection', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    const list = page.getByTestId('list-instances');
    const row = list.getByRole('row').filter({ has: page.getByTestId('instance-protected') });
    await row.locator('td:not(:has(a))').first().click();
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('action-protection').click();
    const d = dialog(page, 'protection');
    await expect(d.locator('#protection-on')).toBeChecked();
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#protection-on').uncheck();
    await shot(page, S, '02-protection-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is no longer protected from scale in');
    await expect(list.getByTestId('instance-protected')).toHaveCount(0);
    expect((await mockState(token)).instances.filter((i) => i.protected_from_scale_in)).toHaveLength(0);
  });

  test('detach: a replacement, or one less down to min_size', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'instances');
    const list = page.getByTestId('list-group-instances');
    await expect(list.getByRole('row')).toHaveCount(5);

    await selectRow(page, 'group-instances', /InService(?!:)/);
    await page.getByTestId('action-detach').click();
    let d = dialog(page, 'detach');
    await expect(d).toContainText('keeps running in oVirt but leaves web-frontend');
    await expect(d.getByTestId('detach-replacement')).toBeVisible();
    await d.locator('#detach-decrement').check();
    await expectHelp(page, 'detach-decrement', 'Desired capacity of web-frontend: 3 → 2.');
    await expect(d.getByTestId('detach-at-min')).toHaveCount(0);
    await shot(page, S, '03-detach-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('detached from web-frontend');
    await expect(list.getByRole('row')).toHaveCount(4);

    // now at min_size (2): with decrement the service refuses
    await selectRow(page, 'group-instances', /InService(?!:)/);
    await page.getByTestId('action-detach').click();
    d = dialog(page, 'detach');
    await d.locator('#detach-decrement').check();
    await expect(d.getByTestId('detach-at-min')).toContainText('at its min size (2)');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('The group is at min_size');
    await expect(d.getByTestId('dialog-error')).toContainText('409');
    await shot(page, S, '04-detach-at-min');
    await d.getByTestId('dialog-cancel').click();

    const st = await mockState(token);
    expect(st.groups.find((g) => g.name === 'web-frontend')!.desired_capacity).toBe(2);
    await page.getByTestId('tab-activity').click();
    const activities = page.getByTestId('list-activities');
    await expect(activities.getByRole('row').nth(1)).toContainText('Detach');
    await expect(activities.getByRole('row').nth(1)).toContainText('Successful');
  });

  test('complete the lifecycle action an instance waits for', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    await page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Pending:Wait' }).getByRole('link').first().click();
    await expect(page.getByTestId('page-title')).toHaveText(/^batch-/);
    await page.getByTestId('tab-lifecycle-actions').click();
    const list = page.getByTestId('list-instance-actions');
    await expect(list.getByRole('row').filter({ hasText: 'register-cmdb' })).toContainText('Waiting');
    await shot(page, S, '05-instance-actions');
    await page.getByTestId('action-complete').click();
    const d = dialog(page, 'complete-action');
    await expect(d.locator('#complete-hook')).toHaveValue('register-cmdb');
    await expect(d.locator('#complete-continue')).toBeChecked();
    await expectHelp(page, 'complete-continue', 'goes in service once all its launching actions continue');
    await shot(page, S, '06-complete-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('register-cmdb');
    await expect(list.getByRole('row').filter({ hasText: 'register-cmdb' })).toContainText('CONTINUE');
    await expect(list.getByRole('row').filter({ hasText: 'register-cmdb' })).toContainText('via the API');
    await expect(page.getByTestId('action-complete')).toBeDisabled();
    const st = await mockState(token);
    expect(st.actions.find((a) => a.lifecycle_hook_name === 'register-cmdb')).toMatchObject({ result: 'CONTINUE', completed_by: 'api' });
  });

  test('extend the wait of a lifecycle action: a heartbeat by the instance', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    await page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Pending:Wait' }).getByRole('link').first().click();
    await page.getByTestId('tab-lifecycle-actions').click();
    const before = (await mockState(token)).actions.find((a) => a.lifecycle_hook_name === 'register-cmdb')!;
    const extend = page.getByTestId('action-extend');
    await expect(extend).toBeEnabled();
    await expect(extend).toHaveAttribute('title', /Record a heartbeat/);
    await injectFault(token, 'asg:record_instance_lifecycle_action_heartbeat', 409, 'The lifecycle action was completed');
    await extend.click();
    await expect(page.getByTestId('toasts')).toContainText('The wait of register-cmdb was not extended: The lifecycle action was completed');
    await extend.click();
    await expect(page.getByTestId('toasts')).toContainText(/The wait of register-cmdb of batch-\S+ is extended until/);
    await shot(page, S, '06b-extend-wait');
    const after = (await mockState(token)).actions.find((a) => a.lifecycle_hook_name === 'register-cmdb')!;
    expect(after.result).toBeNull();
    expect(after.expires_at >= before.expires_at).toBe(true);
  });

  test('lifecycle hooks: create, edit, remove', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'lifecycle-hooks');
    const list = page.getByTestId('list-hooks');
    await expect(list.getByRole('row')).toHaveCount(3);
    await expect(list.getByRole('row').filter({ hasText: 'configure' })).toContainText('ops-webhook');
    await shot(page, S, '07-hooks');

    await page.getByTestId('hook-new').click();
    const d = dialog(page, 'hook');
    await d.locator('#hook-name').fill('drain-sessions');
    await d.locator('#hook-terminating').check();
    await d.locator('#hook-heartbeat').fill('20');
    await expect(d).toContainText('From 30 to 7200');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#hook-heartbeat').fill('120');
    await d.locator('#hook-continue').check();
    await selectByText(d.locator('#hook-target'), 'ops-webhook');
    await d.locator('#hook-metadata').fill('{"lb": "web"}');
    await expect(d.getByTestId('hook-test-info')).toBeVisible();
    await shot(page, S, '08-hook-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('a test notification was sent');
    await expect(list.getByRole('row')).toHaveCount(4);
    let st = await mockState(token);
    expect(st.hooks.find((h) => h.name === 'drain-sessions')).toMatchObject({
      transition: 'autoscaling:EC2_INSTANCE_TERMINATING',
      default_result: 'CONTINUE',
      heartbeat_timeout: 120,
      notification_metadata: '{"lb": "web"}',
    });
    expect(st.sent).toContainEqual(['ops-webhook', 'autoscaling:TEST_NOTIFICATION']);

    await selectRow(page, 'hooks', 'drain-sessions');
    await page.getByTestId('hook-edit').click();
    await expect(d.locator('#hook-launching')).toBeDisabled();
    await d.locator('#hook-heartbeat').fill('600');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    st = await mockState(token);
    expect(st.hooks.find((h) => h.name === 'drain-sessions')!.heartbeat_timeout).toBe(600);

    await selectRow(page, 'hooks', 'configure');
    await page.getByTestId('hook-remove').click();
    const r = dialog(page, 'remove-hook');
    await expect(r).toContainText('Instances waiting for this hook are abandoned');
    await r.getByTestId('dialog-ok').click();
    await expect(r).toBeHidden();
    await expect(list.getByRole('row')).toHaveCount(3);
    await expect(list).not.toContainText('configure');
  });

  test('notifications of a group', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'notifications');
    const list = page.getByTestId('list-notifications');
    await expect(list.getByRole('row')).toHaveCount(3);
    await shot(page, S, '09-notifications');

    await page.getByTestId('notification-new').click();
    const d = dialog(page, 'notification');
    // the targets the group already notifies are not offered
    await expect(d.locator('#notification-target option', { hasText: 'ops-webhook' })).toHaveCount(0);
    await selectByText(d.locator('#notification-target'), 'asg-events');
    for (const e of ['launch', 'launch_error', 'terminate', 'terminate_error', 'termination_warning_cancelled']) await d.locator(`#event-${e}`).uncheck();
    await expect(d.locator('#event-termination_warning')).toBeChecked();
    await shot(page, S, '10-notification-dialog');
    await d.locator('#event-termination_warning').uncheck();
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#event-termination_warning').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Notifications to asg-events saved');
    await expect(list.getByRole('row')).toHaveCount(4);

    await selectRow(page, 'notifications', 'asg-events');
    await page.getByTestId('notification-edit').click();
    await d.locator('#event-termination_warning_cancelled').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    const st = await mockState(token);
    const web = st.groups.find((g) => g.name === 'web-frontend')!;
    const queue = st.targets.find((x) => x.name === 'asg-events')!;
    expect(st.groupNotifications.find((n) => n.autoscaling_group_id === web.id && n.notification_target_id === queue.id)!.events).toEqual([
      'autoscaling:EC2_INSTANCE_TERMINATION_WARNING',
      'autoscaling:EC2_INSTANCE_TERMINATION_WARNING_CANCELLED',
    ]);

    await selectRow(page, 'notifications', 'asg-events');
    await page.getByTestId('notification-remove').click();
    await dialog(page, 'remove-notification').getByTestId('dialog-ok').click();
    await expect(list.getByRole('row')).toHaveCount(3);
  });

  test('activity of a group', async ({ page, openApp }) => {
    await openApp('/groups');
    await groupTab(page, 'activity');
    const list = page.getByTestId('list-activities');
    // a notice cancelled when the capacity was needed again, and the one running now
    await expect(list.getByRole('row').filter({ hasText: 'Cancelled' })).toContainText('needed again before the termination notice ran out');
    await expect(list.getByRole('row').filter({ hasText: 'Terminate' }).filter({ hasText: 'In progress' })).toHaveCount(1);
    await expect(list.getByRole('row').filter({ hasText: 'Launch' }).first()).toContainText('Successful');
    await shot(page, S, '11-activity');
  });

  test('a group: termination notice and scale-in protection of new instances', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.locator('#group-notice')).toHaveValue('120');
    await d.locator('#group-notice').fill('30');
    await expect(d).toContainText('0, or from 60 to 3600');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#group-notice').scrollIntoViewIfNeeded();
    await shot(page, S, '12-group-notice-range');
    await d.locator('#group-notice').fill('0');
    await d.locator('#group-protect-new').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    const web = (await mockState(token)).groups.find((g) => g.name === 'web-frontend')!;
    expect(web).toMatchObject({ termination_notice_seconds: 0, new_instances_protected_from_scale_in: true });
    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('group-notice')).toHaveText('none');
  });
});

test.describe('Notification targets', () => {
  test('list; Test delivers or reports the failure', async ({ page, openApp }) => {
    await openApp('/notification-targets');
    await expect(page.getByTestId('page-title')).toHaveText('Notification targets');
    const list = page.getByTestId('list-targets');
    await expect(list.getByRole('row')).toHaveCount(5);
    await expect(list.getByRole('row').filter({ hasText: 'ops-webhook' })).toContainText('lifecycle hook web-frontend/configure');
    await expect(list).not.toContainText('hmac-key');
    await shot(page, S, '13-targets');

    await selectRow(page, 'targets', 'legacy-rabbit');
    await page.getByTestId('action-test').click();
    await expect(page.getByTestId('toasts')).toContainText('The test notification to legacy-rabbit was not delivered: Connection refused');
    await selectRow(page, 'targets', 'ops-webhook');
    await page.getByTestId('action-test').click();
    await expect(page.getByTestId('toasts')).toContainText('A test notification was delivered to ops-webhook');
    await shot(page, S, '14-targets-tested', { toasts: true });

    // a target in use cannot be removed
    await page.getByTestId('action-remove').click();
    const r = dialog(page, 'remove-target');
    await expect(r).toContainText('The target is used by: lifecycle hook web-frontend/configure');
    await expect(r.getByTestId('dialog-ok')).toBeDisabled();
    await r.getByTestId('dialog-cancel').click();
  });

  test('create, edit, remove', async ({ page, openApp }) => {
    const token = await openApp('/notification-targets');
    const list = page.getByTestId('list-targets');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'target');
    await d.locator('#target-name').fill('ops-rabbit');
    await d.locator('#target-type').selectOption('amqp');
    await d.locator('#target-url').fill('amqps://asg:pw@rabbit.example.com:5671/ops');
    await expect(d).toContainText('Give the password as the secret, not in the URL');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#target-url').fill('amqps://asg@rabbit.example.com:5671/ops');
    await d.locator('#target-exchange').fill('autoscaling');
    await d.locator('#target-routing-key').fill('events');
    await d.locator('#target-secret').fill('s3cret');
    await expectHelp(page, 'target-secret', 'Stored encrypted, never shown again.');
    await d.locator('#target-verify-tls').uncheck();
    await expect(d.getByTestId('target-no-verify')).toBeVisible();
    await shot(page, S, '15-target-dialog-amqp');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('ops-rabbit');
    await expect(list.getByRole('row').filter({ hasText: 'ops-rabbit' })).toContainText('amqps://asg@rabbit.example.com:5671/ops → autoscaling / events');
    let st = await mockState(token);
    expect(st.targets.find((x) => x.name === 'ops-rabbit')).toMatchObject({ type: 'amqp', secret: 's3cret', verify_tls: false });

    // SNS: a topic and a region, no URL
    await page.getByTestId('action-new').click();
    await d.locator('#target-name').fill('local-sns');
    await d.locator('#target-type').selectOption('sns');
    await d.locator('#target-topic').fill('arn:aws:sns:us-east-1:000000000000:asg');
    await d.locator('#target-region').fill('us-east-1');
    await d.locator('#target-endpoint').fill('localstack:4566');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#target-endpoint').fill('http://localstack:4566');
    await shot(page, S, '16-target-dialog-sns');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();

    // the stored secret: kept, replaced or removed
    await selectRow(page, 'targets', 'ops-webhook');
    await page.getByTestId('action-edit').click();
    await expect(d.locator('#target-type')).toBeDisabled();
    await expect(d.locator('#target-secret')).toHaveAttribute('placeholder', /stored/);
    await d.locator('#target-remove-secret').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(list.getByRole('row').filter({ hasText: 'ops-webhook' })).not.toContainText('stored');
    st = await mockState(token);
    expect(st.targets.find((x) => x.name === 'ops-webhook')!.secret).toBeNull();

    await selectRow(page, 'targets', 'legacy-rabbit');
    await page.getByTestId('action-remove').click();
    await dialog(page, 'remove-target').getByTestId('dialog-ok').click();
    await expect(list).not.toContainText('legacy-rabbit');
    await expect(list.getByRole('row')).toHaveCount(6);
  });

  test('a service without its secret key: 503 in the dialog', async ({ page, openApp }) => {
    const token = await openApp('/notification-targets');
    await injectFault(token, 'asg:create_notification_target', 503, 'Secrets cannot be stored: [SECURITY] secret-key-file is not readable');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'target');
    await d.locator('#target-name').fill('signed-hook');
    await d.locator('#target-url').fill('https://hooks.example.com/asg');
    await d.locator('#target-secret').fill('s3cret');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('secret-key-file is not readable');
    await expect(d.getByTestId('dialog-error')).toContainText('503');
    await shot(page, S, '17-target-secret-503');
    expect((await mockState(token)).targets.find((x) => x.name === 'signed-hook')).toBeUndefined();
  });
});
