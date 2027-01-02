import type { Page } from '@playwright/test';
import { dialog, expect, expectHelp, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '18-managed-groups';

const nav = (page: Page, name: string) => page.getByTestId('asg-nav').getByRole('link', { name }).click();
const list = (page: Page, id: string) => page.getByTestId(`list-${id}`);
/** The switch of a list; PatternFly hides its input under the label. */
const show = (page: Page, id: string) => list(page, id).locator(`label[for="managed-${id}"]`).first();

async function expectDisabled(page: Page, ids: string[]) {
  for (const id of ids) await expect(page.getByTestId(id), id).toBeDisabled();
}

// scenario managed: groups, launch templates and a target that Kubernetes and a load balancing
// service made for themselves, next to the ones of people
test.describe('Objects managed by other services', () => {
  test('the lists leave them out until they are shown', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'managed' });
    const groups = list(page, 'groups');
    await expect(page.getByTestId('link-web-frontend')).toBeVisible();
    await expect(page.getByTestId('link-ovks-prod-nodes')).toHaveCount(0);
    await expect(groups).toContainText('Show managed (3)');
    await expectHelp(page, 'managed', 'Only that service can change or remove them.');
    await shot(page, S, '01-groups-hidden');

    await show(page, 'groups').click();
    const row = groups.getByRole('row').filter({ hasText: 'ovks-prod-nodes' });
    await expect(row.getByTestId('managed-label')).toHaveText('Kubernetes');
    await expect(groups.getByRole('row').filter({ hasText: 'alb-shop' }).getByTestId('managed-label')).toHaveText('Load Balancing');
    await expect(groups.getByRole('row').filter({ hasText: 'web-frontend' }).getByTestId('managed-label')).toHaveCount(0);
    await shot(page, S, '02-groups-shown', { hover: row.getByTestId('managed-label') });

    await selectRow(page, 'groups', 'ovks-prod-nodes');
    await expectDisabled(page, ['action-edit', 'action-processes', 'action-remove']);
    await selectRow(page, 'groups', 'web-frontend');
    await expect(page.getByTestId('action-edit')).toBeEnabled();

    // one switch for all lists, remembered
    await nav(page, 'Instances');
    await expect(list(page, 'instances').getByTestId('managed-label')).toHaveCount(8);
    await selectRow(page, 'instances', 'ovks-prod-masters');
    await expectDisabled(page, ['action-terminate', 'action-detach', 'action-protection', 'action-health', 'action-standby']);
    await shot(page, S, '03-instances-shown');
    await nav(page, 'Launch templates');
    await expect(page.getByTestId('link-ovks-prod')).toBeVisible();
    await selectRow(page, 'launch-templates', 'ovks-prod');
    await expectDisabled(page, ['action-edit', 'action-new-version', 'action-remove']);
    await nav(page, 'Notification targets');
    await expect(list(page, 'targets').getByTestId('managed-label')).toHaveText('Kubernetes');
    await selectRow(page, 'targets', 'ovks-prod');
    await expectDisabled(page, ['action-edit', 'action-remove', 'action-test']);
    await shot(page, S, '04-targets-shown');
    await page.reload();
    await expect(list(page, 'targets').getByTestId('managed-label')).toHaveCount(1);
    await show(page, 'targets').click();
    await expect(list(page, 'targets').getByTestId('managed-label')).toHaveCount(0);
    await nav(page, 'Instances');
    await expect(list(page, 'instances')).toContainText('Show managed (8)');
    await expect(list(page, 'instances').getByTestId('managed-label')).toHaveCount(0);
  });

  test('a managed group opens by its link, read only, and leads to its service', async ({ page, openApp }) => {
    const token = await openApp('/dashboard', { scenario: 'managed' });
    const s = await mockState(token);
    const nodes = s.groups.find((g) => g.name === 'ovks-prod-nodes')!;
    const at = async (route: string) => {
      await page.evaluate((r) => void (location.hash = `#${r}`), route);
    };
    await at(`/groups/${nodes.id}`);
    const notice = page.getByTestId('managed-notice');
    await expect(notice).toContainText('Managed by Kubernetes');
    await expect(notice).toContainText('ovirt-k8s-service@internal-authz');
    await expect(notice.getByTestId('managed-open')).toHaveAttribute('href', '/ovirt-k8s-service-ui/#/clusters/prod');
    await expectDisabled(page, ['action-edit', 'action-processes', 'action-remove']);
    await shot(page, S, '05-group');

    await page.getByTestId('tab-policies').click();
    await expectDisabled(page, ['policy-new']);
    await page.getByTestId('tab-lifecycle-hooks').click();
    await selectRow(page, 'hooks', 'drain-node');
    await expectDisabled(page, ['hook-new', 'hook-edit', 'hook-remove']);
    await shot(page, S, '06-group-hooks');
    await page.getByTestId('tab-notifications').click();
    await expectDisabled(page, ['notification-new']);
    await page.getByTestId('tab-load-balancing').click();
    await expectDisabled(page, ['balancer-new', 'lb-attach']);
    await page.getByTestId('tab-instance-refresh').click();
    await expectDisabled(page, ['refresh-start', 'refresh-cancel', 'refresh-rollback']);

    // its instances and its launch template are as managed as the group
    const vm = s.instances.find((i) => i.autoscaling_group_id === nodes.id)!;
    await at(`/instances/${vm.instance_id}`);
    await expect(notice).toContainText('Managed by Kubernetes');
    await expectDisabled(page, ['action-terminate', 'action-detach', 'action-health']);
    await at(`/launch-templates/${nodes.launch_template_id}/versions`);
    await expect(notice).toContainText('Managed by Kubernetes');
    await expectDisabled(page, ['action-edit', 'action-new-version-header', 'action-remove', 'action-new-version']);
    await expect(page.getByTestId('tab-versions')).toContainText('(1)');
    await shot(page, S, '07-launch-template');

    // a service with its UI on another host
    await at(`/groups/${s.groups.find((g) => g.name === 'alb-shop')!.id}`);
    await expect(notice.getByTestId('managed-open')).toHaveAttribute('href', 'https://balancing.example.com/#/load-balancers/shop');
    await expect(notice.getByTestId('managed-open')).toHaveAttribute('target', '_blank');
    // no banner at a group of people
    await at(`/groups/${s.groups.find((g) => g.name === 'web-frontend')!.id}`);
    await expect(page.getByTestId('action-edit')).toBeEnabled();
    await expect(notice).toHaveCount(0);
  });

  test('the dashboard counts them apart and keeps their events', async ({ page, openApp }) => {
    await openApp('/dashboard', { scenario: 'managed' });
    await expect(page.getByTestId('tile-groups').locator('.asg-tile-value')).toHaveText('5');
    await expect(page.getByTestId('tile-groups-managed')).toHaveText('Managed by other services: 3');
    await expect(page.getByTestId('list-dash-groups')).not.toContainText('ovks-prod');
    await expect(page.getByTestId('attention-managed')).toHaveText('Managed groups with problems: 1');
    await expect(page.getByTestId('dash-attention')).not.toContainText('ovks-prod');
    await expect(page.getByTestId('dash-events')).toContainText('ovks-prod-nodes');
    await shot(page, S, '08-dashboard');
  });

  test('a group of people is not offered what is managed', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'managed' });
    await page.getByTestId('action-new').click();
    const options = dialog(page, 'group').locator('#group-lt option');
    await expect(options.filter({ hasText: 'k8s-node' })).toHaveCount(1);
    await expect(options.filter({ hasText: 'ovks-prod' })).toHaveCount(0);
    // but its name is taken
    await dialog(page, 'group').locator('#group-name').fill('ovks-prod-nodes');
    await expect(dialog(page, 'group')).toContainText('Another group has this name');
  });

  test('opens the page of the service in its place of WebAdmin', { tag: '@browsers' }, async ({ page, openWebAdmin }) => {
    await openWebAdmin({ scenario: 'managed', place: 'autoscaling' });
    const frame = page.frameLocator('[data-testid="place-autoscaling"]');
    await frame.getByTestId('dash-events').getByRole('link', { name: 'ovks-prod-nodes' }).first().click();
    await frame.getByTestId('managed-open').click();
    await expect(page).toHaveURL(/#kubernetes$/);
    await expect(page.frameLocator('[data-testid="place-kubernetes"]').locator('body')).toHaveAttribute('data-hash', '#/clusters/prod');
  });

  test('in Russian', async ({ page, openApp }) => {
    const token = await openApp('/groups', { scenario: 'managed', locale: 'ru_RU' });
    await expect(list(page, 'groups')).toContainText('Показать управляемые (3)');
    const id = (await mockState(token)).groups.find((g) => g.name === 'ovks-prod-masters')!.id;
    await page.evaluate((x) => void (location.hash = `#/groups/${x}`), id);
    await expect(page.getByTestId('managed-notice')).toContainText('Управляет Kubernetes');
    await shot(page, S, '09-group-ru');
  });
});
