import type { Locator, Page } from '@playwright/test';
import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '13-load-balancing';

/** Opens a tab of orders-api (or another group) from the list of groups. */
async function groupTab(page: Page, tab: string, group = 'orders-api') {
  await page.getByTestId(`link-${group}`).click();
  await expect(page.getByTestId('page-title')).toHaveText(group);
  await page.getByTestId(`tab-${tab}`).click();
}

/** Selects a row of a list by clicking a cell without a link. */
async function select(row: Locator) {
  await row.locator('td:not(:has(a))').first().click();
  await expect(row).toHaveAttribute('aria-selected', 'true');
}

test.describe('Load balancing', () => {
  test('a group behind a pool: health check, maintenance policy, pools and members', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-orders-api').click();
    await expect(page.getByTestId('group-health-check')).toHaveText('oVirt and load balancers, grace period 5 min');
    await expect(page.getByTestId('group-maintenance')).toHaveText('min 100 %, max 200 %: the replacement is launched and in service first');
    await expect(page.getByTestId('tab-load-balancing')).toContainText('Load balancing (1)');
    await shot(page, S, '01-group-general');

    await page.getByTestId('tab-load-balancing').click();
    const list = page.getByTestId('list-load-balancers');
    await expect(list.getByRole('row')).toHaveCount(2);
    const row = list.getByRole('row').nth(1);
    await expect(row).toContainText('api-lb');
    await expect(row).toContainText('10.20.0.10');
    await expect(row).toContainText('Degraded');
    await expect(row).toContainText('api-pool');
    await expect(row).toContainText('health monitor');
    await expect(row).toContainText('api-http TCP:8080');
    await expect(row).toContainText('backend-v4 10.20.0.0/24');
    await expect(row).toContainText('2 min');
    await expect(row).toContainText('2 in service');
    await expect(row).toContainText('Added');
    // the only pool: its members are shown without a selection
    await expect(page.getByTestId('lb-members-title')).toHaveText('Members in api-pool (api-lb)');
    const members = page.getByTestId('list-lb-members');
    await expect(members.getByRole('row')).toHaveCount(3);
    await expect(members.getByRole('row').filter({ hasText: 'Error' })).toContainText(/10\.20\.0\.\d+:8080/);
    await expect(members.getByRole('row').filter({ hasText: 'Online' })).toContainText('InService');
    await shot(page, S, '02-load-balancing-tab');
  });

  test('attach a pool: load balancer, listener, pool; the warnings of the service', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'load-balancing');
    await page.getByTestId('lb-attach').click();
    const d = dialog(page, 'lb-attach');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await expect(d.locator('#lb-pool')).toBeDisabled();
    await selectByText(d.locator('#lb-lb'), 'api-lb');
    // a listener chooses its default pool and port
    await selectByText(d.locator('#lb-listener'), 'api-admin');
    await expect(d.locator('#lb-pool option:checked')).toContainText('api-admin-pool');
    await expect(d.locator('#lb-port')).toHaveValue('9090');
    await expect(d.locator('#lb-subnet option:checked')).toHaveText('The VIP subnet of the load balancer (backend-v4 10.20.0.0/24)');
    // orders-api checks the health in load balancers: a pool without a health monitor
    await expect(d.getByTestId('warning-monitor')).toContainText('The pool has no health monitor');
    await d.locator('#lb-delay').fill('5000');
    await expect(d).toContainText('From 0 to 3600');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#lb-delay').fill('60');
    await shot(page, S, '03-attach-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Pool api-admin-pool (api-lb) attached to orders-api');
    const warnings = page.getByTestId('lb-warnings');
    await expect(warnings).toContainText('Pool api-admin-pool (api-lb) attached, but:');
    await expect(warnings).toContainText('no NIC on network prod-backend (NICs on: none)');
    await expect(warnings).toContainText('The pool has no health monitor');
    await expect(page.getByTestId('list-load-balancers').getByRole('row')).toHaveCount(3);
    await shot(page, S, '04-attached-with-warnings');

    const st = await mockState(token);
    const pool = st.provider.pools.find((p) => p.name === 'api-admin-pool')!;
    const backend = st.provider.subnets.find((x) => x.name === 'backend-v4')!;
    expect(st.lbAttachments.find((a) => a.pool_id === pool.id)).toMatchObject({ protocol_port: 9090, deregistration_delay: 60, subnet_id: backend.id, state: 'Added' });
    // its members: the two instances of orders-api in service
    const added = st.lbAttachments.find((a) => a.pool_id === pool.id)!;
    expect(st.lbMembers.filter((m) => m.attachment_id === added.id)).toHaveLength(2);

    // with two pools, the members are those of the selected one
    await expect(page.getByTestId('lb-members-title')).toHaveCount(0);
    await selectRow(page, 'load-balancers', 'api-admin-pool');
    await expect(page.getByTestId('lb-members-title')).toHaveText('Members in api-admin-pool (api-lb)');
    await expect(page.getByTestId('list-lb-members').getByRole('row').filter({ hasText: 'No monitor' })).toHaveCount(2);
  });

  test('change the deregistration delay; detach: the members drain', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'load-balancing');
    await selectRow(page, 'load-balancers', 'api-pool');
    await page.getByTestId('lb-edit').click();
    const e = dialog(page, 'lb-edit');
    await expect(e.locator('#lb-delay')).toHaveValue('120');
    await expect(e.getByTestId('dialog-ok')).toBeDisabled();
    await e.locator('#lb-delay').fill('4000');
    await expect(e).toContainText('From 0 to 3600');
    await e.locator('#lb-delay').fill('30');
    await shot(page, S, '05-edit-delay');
    await e.getByTestId('dialog-ok').click();
    await expect(e).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Deregistration delay of api-pool (api-lb) saved');
    const list = page.getByTestId('list-load-balancers');
    await expect(list.getByRole('row').nth(1)).toContainText('30 s');

    await page.getByTestId('lb-detach').click();
    const d = dialog(page, 'lb-detach');
    await expect(d).toContainText('api-pool (api-lb)');
    await expect(d).toContainText('take no new connections for 30 s, then they are deleted');
    await shot(page, S, '06-detach-confirm');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Pool api-pool (api-lb) is being detached');
    const row = list.getByRole('row').nth(1);
    await expect(row).toContainText('Removing');
    await expect(row).toContainText('2 draining');
    await selectRow(page, 'load-balancers', 'api-pool');
    await expect(page.getByTestId('lb-edit')).toBeDisabled();
    await expect(page.getByTestId('lb-detach')).toBeDisabled();
    const members = page.getByTestId('list-lb-members');
    await expect(members.getByRole('row').filter({ hasText: 'Draining' })).toHaveCount(2);
    await expect(members.getByRole('row').filter({ hasText: 'Draining' }).first()).toContainText('until');
    await shot(page, S, '07-detaching');
    const st = await mockState(token);
    expect(st.lbAttachments.find((a) => a.deregistration_delay === 30)).toMatchObject({ state: 'Removing' });
  });

  test('a group without pools and the lb health check; without the provider the IDs are typed in', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'provider:listPools', 502, 'Octavia is down', 20);
    await openApp('/groups', { token });
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-edit').click();
    const g = dialog(page, 'group');
    await g.locator('#group-health-lb').check();
    await g.getByTestId('dialog-ok').click();
    await expect(g).toBeHidden();
    await groupTab(page, 'load-balancing', 'web-frontend');
    await expect(page.getByTestId('lb-check-no-pools')).toContainText('no pool is attached');
    await expect(page.getByTestId('lb-catalog-error')).toContainText('The load balancers of ovirt-provider-ovn cannot be read');
    await expect(page.getByTestId('empty-state')).toContainText('No load balancer pools');
    await shot(page, S, '08-no-pools-no-provider');

    await page.getByTestId('lb-attach').click();
    const d = dialog(page, 'lb-attach');
    await expect(d.getByTestId('lb-by-ids')).toBeVisible();
    await d.locator('#lb-pool-id').fill('web-pool');
    await expect(d).toContainText('A UUID');
    const st = await mockState(token);
    await d.locator('#lb-pool-id').fill(st.provider.pools.find((p) => p.name === 'web-pool')!.id);
    await d.locator('#lb-port').fill('80');
    await shot(page, S, '09-attach-by-ids');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    // no names: the ids of the pool and the load balancer
    const row = page.getByTestId('list-load-balancers').getByRole('row').nth(1);
    await expect(row).toContainText(st.provider.pools.find((p) => p.name === 'web-pool')!.id);
    await expect(row).toContainText('4 in service');
    await expect(page.getByTestId('lb-check-no-pools')).toHaveCount(0);
  });

  test('without the subnets of the provider the subnet is an ID', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'provider:listSubnets', 502, 'Neutron is down', 20);
    await openApp('/groups', { token });
    await groupTab(page, 'load-balancing');
    await expect(page.getByTestId('lb-catalog-partial')).toContainText('their IDs are shown');
    await page.getByTestId('lb-attach').click();
    const d = dialog(page, 'lb-attach');
    await selectByText(d.locator('#lb-lb'), 'web-lb');
    await selectByText(d.locator('#lb-pool'), 'web-pool');
    await expect(d.locator('#lb-subnet')).toHaveAttribute('placeholder', 'The VIP subnet of the load balancer');
    await d.locator('#lb-subnet').fill('frontend-v4');
    await expect(d).toContainText('A UUID');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
  });

  test('the pools of an instance', async ({ page, openApp }) => {
    await openApp('/groups');
    await groupTab(page, 'instances');
    const row = page.getByTestId('list-group-instances').getByRole('row').filter({ has: page.getByTestId('instance-unhealthy') });
    await row.getByRole('link').first().click();
    await page.getByTestId('tab-load-balancing').click();
    const list = page.getByTestId('list-instance-members');
    await expect(list.getByRole('row')).toHaveCount(2);
    await expect(list.getByRole('row').nth(1)).toContainText('api-pool (api-lb)');
    await expect(list.getByRole('row').nth(1)).toContainText('Error');
    await shot(page, S, '10-instance-members');
  });
});

test.describe('Instance health and standby', () => {
  test('an unhealthy instance and its replacement', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    const list = page.getByTestId('list-instances');
    const sick = list.getByRole('row').filter({ has: page.getByTestId('instance-unhealthy') });
    await expect(sick).toHaveCount(1);
    await expect(sick).toContainText('orders-api');
    const replacement = list.getByRole('row').filter({ has: page.getByTestId('instance-replacement') });
    await expect(replacement).toContainText('Pending');
    await expect(replacement).toContainText(/replaces orders-[0-9a-f]{6}/);
    await expect(list.getByRole('row').filter({ hasText: 'Standby' })).toContainText('orders-api');
    await shot(page, S, '11-instances');

    await sick.getByRole('link').first().click();
    await expect(page.getByTestId('instance-health')).toContainText('Unhealthy');
    await expect(page.getByTestId('instance-health')).toContainText('The health monitor of load balancer pool');
    await expect(page.getByTestId('fields')).toContainText('Replaced by');
    await shot(page, S, '12-unhealthy-details');
    // the replacement has started: Healthy is refused
    await page.getByTestId('action-health').click();
    const d = dialog(page, 'health');
    await expect(d.getByTestId('health-now')).toContainText('Unhealthy now: The health monitor of load balancer pool');
    await expect(d.locator('#health-healthy')).toBeChecked();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toContainText('The replacement of the instance has started');
    await shot(page, S, '13-healthy-refused');
    expect((await mockState(token)).instances.filter((i) => i.health_status === 'Unhealthy')).toHaveLength(1);
  });

  test('set an instance unhealthy: the group replaces it', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'instances');
    const list = page.getByTestId('list-group-instances');
    const healthy = list.getByRole('row').filter({ hasText: /InService(?!:)/ }).filter({ hasNot: page.getByTestId('instance-unhealthy') });
    await select(healthy);
    await page.getByTestId('action-health').click();
    const d = dialog(page, 'health');
    await expect(d.locator('#health-unhealthy')).toBeChecked();
    await expectHelp(page, 'health-unhealthy', 'A replacement is launched first (up to 200 % of the desired capacity)');
    await expect(d.locator('#health-grace')).toBeChecked();
    await expectHelp(page, 'health-grace', 'Refuse while the instance went in service less than 300 s ago.');
    await shot(page, S, '14-set-unhealthy');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is unhealthy: the group replaces it');
    await expect(list.getByTestId('instance-unhealthy')).toHaveCount(2);
    expect((await mockState(token)).instances.filter((i) => i.health_status === 'Unhealthy')).toHaveLength(2);
  });

  test('standby: exit, then enter with one less', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await groupTab(page, 'instances');
    const list = page.getByTestId('list-group-instances');
    await select(list.getByRole('row').filter({ hasText: 'Standby' }));
    await expect(page.getByTestId('action-standby')).toHaveText('Exit standby');
    await expect(page.getByTestId('action-health')).toBeDisabled();
    await page.getByTestId('action-standby').click();
    const x = dialog(page, 'standby');
    await expect(x.getByTestId('standby-capacity')).toHaveText('Desired capacity of orders-api: 2 → 3.');
    await shot(page, S, '15-exit-standby');
    await x.getByTestId('dialog-ok').click();
    await expect(x).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is returning to service');
    await expect(list.getByRole('row').filter({ hasText: 'Standby' })).toHaveCount(0);

    const healthy = list.getByRole('row').filter({ hasText: /InService(?!:)/ }).filter({ hasNot: page.getByTestId('instance-unhealthy') });
    await select(healthy);
    await expect(page.getByTestId('action-standby')).toHaveText('Enter standby');
    await page.getByTestId('action-standby').click();
    const d = dialog(page, 'standby');
    await expect(d.getByTestId('standby-replacement')).toBeVisible();
    await d.locator('#standby-decrement').check();
    await expect(d.getByTestId('standby-replacement')).toHaveCount(0);
    await expect(d.getByTestId('standby-at-min')).toHaveCount(0);
    await expectHelp(page, 'standby-decrement', 'Desired capacity of orders-api: 3 → 2.');
    await shot(page, S, '16-enter-standby');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is moving to standby');
    // its members drain first
    await expect(list.getByRole('row').filter({ hasText: 'EnteringStandby' })).toHaveCount(1);
    await shot(page, S, '17-entering-standby');

    const st = await mockState(token);
    expect(st.groups.find((g) => g.name === 'orders-api')!.desired_capacity).toBe(2);
    await page.getByTestId('tab-activity').click();
    const activity = page.getByTestId('list-activities');
    // and the one of the instance that was in standby already
    await expect(activity.getByRole('row').filter({ hasText: 'Enter standby' })).toHaveCount(2);
    await expect(activity.getByRole('row').filter({ hasText: 'Exit standby' })).toHaveCount(1);
  });
});

test.describe('Group health settings', () => {
  test('health check, grace period and the instance maintenance policy', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.locator('#group-health-ovirt')).toBeChecked();
    await expect(d.locator('#group-grace')).toHaveValue('300');
    await expect(d.locator('#group-maintenance')).not.toBeChecked();
    await d.locator('#group-health-lb').check();
    await d.locator('#group-grace').fill('8000');
    await expect(d).toContainText('From 0 to 7200');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#group-grace').fill('600');
    await d.locator('#group-maintenance').check();
    await expectHelp(page, 'group-max-healthy', 'min 90 %, max 120 %: the replacement is launched and in service first');
    await d.locator('#group-min-healthy').fill('100');
    await d.locator('#group-max-healthy').fill('100');
    await expect(d).toContainText('Min and max cannot both be 100: nothing could be replaced');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#group-min-healthy').fill('50');
    await d.locator('#group-max-healthy').fill('200');
    await expect(d).toContainText('Max may exceed min by at most 100');
    await d.locator('#group-max-healthy').fill('150');
    await d.locator('#group-maintenance').scrollIntoViewIfNeeded();
    await shot(page, S, '18-group-health-section');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    let web = (await mockState(token)).groups.find((g) => g.name === 'web-frontend')!;
    expect(web).toMatchObject({ health_check_type: 'lb', health_check_grace_period: 600, instance_maintenance_policy: { min_healthy_percentage: 50, max_healthy_percentage: 150 } });

    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('group-health-check')).toHaveText('oVirt and load balancers, grace period 10 min');
    await expect(page.getByTestId('group-maintenance')).toHaveText('min 50 %, max 150 %: the replacement is launched and in service first');

    // without the policy: null
    await page.getByTestId('action-edit').click();
    await d.locator('#group-maintenance').uncheck();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('group-maintenance')).toHaveText('none: an unhealthy instance is terminated first');
    web = (await mockState(token)).groups.find((g) => g.name === 'web-frontend')!;
    expect(web.instance_maintenance_policy).toBeNull();
  });

  test('service info: ovirt-provider-ovn', async ({ page, openApp }) => {
    await openApp('/service');
    await expect(page.getByTestId('provider-state')).toContainText('available (2 load balancers)');
  });

  test('Russian', async ({ page, openApp }) => {
    await openApp('/groups', { locale: 'ru_RU' });
    await groupTab(page, 'load-balancing');
    await expect(page.getByTestId('lb-members-title')).toHaveText('Участники в api-pool (api-lb)');
    await shot(page, S, '19-load-balancing-ru');
    await page.getByTestId('lb-attach').click();
    await selectByText(dialog(page, 'lb-attach').locator('#lb-lb'), 'api-lb');
    await shot(page, S, '20-attach-ru');
  });
});
