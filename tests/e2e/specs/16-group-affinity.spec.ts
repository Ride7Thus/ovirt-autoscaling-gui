import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '16-group-affinity';

// scenario affinity: k8s-masters keeps its VMs on different hosts with a hard rule, its
// cluster Staging has one host, so the second VM waits for a host
test.describe('Affinity of a group', () => {
  test('a VM that waits for a host', async ({ page, openApp }) => {
    await openApp('/dashboard', { scenario: 'affinity' });
    await expect(page.getByTestId('dash-attention')).toContainText('waits for a host: none satisfies its affinity rule');

    await page.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await page.getByTestId('link-k8s-masters').click();
    await expect(page.getByTestId('group-affinity-rule')).toHaveText('on different hosts, hard rule');
    await expect(page.getByTestId('group-affinity-current')).toHaveText('asg-k8s-masters 2 instance(s)');
    await expect(page.getByTestId('group-affinity-current').getByRole('link')).toHaveAttribute('href', '/ovirt-engine/webadmin/#clusters-affinity_groups;name=Staging');
    await shot(page, S, '01-general');

    await page.getByTestId('tab-instances').click();
    const waits = page.getByTestId('list-group-instances').getByTestId('instance-waits-for-host');
    await expect(waits).toHaveCount(1);
    await shot(page, S, '02-instances-waiting', { hover: waits });

    await page.getByTestId('list-group-instances').getByRole('row').filter({ has: page.getByTestId('instance-waits-for-host') }).getByRole('link').first().click();
    await expect(page.getByTestId('instance-placement-reason')).toContainText('There is no host that satisfies current scheduling constraints');
    await expect(page.getByTestId('instance-affinity')).toHaveText('asg-k8s-masters');
    await shot(page, S, '03-instance');
  });

  test('create one for the group: soft by default, a hard rule is checked against the hosts', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.locator('#group-affinity-none')).toBeChecked();
    await d.locator('#group-affinity-own').check();
    await expectHelp(page, 'group-affinity-own', 'makes the affinity group asg-batch-workers in oVirt');
    await expect(d.locator('#group-affinity-spread')).toBeChecked();
    await expect(d.locator('#group-affinity-hard')).not.toBeChecked();
    await expect(d.getByTestId('warning-affinity-hosts')).toHaveCount(0);

    // three hosts in Production
    await d.locator('#group-affinity-hard').check();
    await expect(d.getByTestId('warning-affinity-hosts')).toContainText('The cluster Production has 3 host(s), and the max size is 20: the VMs beyond 3 wait until a host is free.');
    await shot(page, S, '04-dialog-own');
    await d.locator('#group-desired').fill('3');
    await d.locator('#group-max').fill('3');
    await expect(d.getByTestId('warning-affinity-hosts')).toContainText('as many as the max size');
    await d.locator('#group-max').fill('2');
    await d.locator('#group-desired').fill('2');
    await expect(d.getByTestId('warning-affinity-hosts')).toHaveCount(0);
    await d.locator('#group-max').fill('20');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    // the warning of the service
    await expect(page.getByTestId('toasts')).toContainText('Affinity group asg-batch-workers runs every VM on a host of its own');
    let st = await mockState(token);
    expect(st.groups.find((x) => x.name === 'batch-workers')!.affinity).toEqual({ rule: 'spread', enforcing: true, affinity_group_ids: [] });
    expect(st.engineAffinityGroups.find((x) => x.name === 'asg-batch-workers')).toMatchObject({ cluster: 'Production', rule: 'spread', enforcing: true });

    // none: the affinity group is removed
    await page.getByTestId('link-batch-workers').click();
    await expect(page.getByTestId('group-affinity-current')).toHaveText('asg-batch-workers 4 instance(s)');
    await page.getByTestId('action-edit').click();
    await expect(d.locator('#group-affinity-hard')).toBeChecked();
    await d.locator('#group-affinity-none').check();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    st = await mockState(token);
    expect(st.groups.find((x) => x.name === 'batch-workers')!.affinity).toBeNull();
    expect(st.engineAffinityGroups.some((x) => x.name === 'asg-batch-workers')).toBe(false);
    await expect(page.getByTestId('group-affinity')).toHaveText('none');
  });

  test('a new group of control plane nodes', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await d.locator('#group-name').fill('masters');
    await selectByText(d.locator('#group-lt'), 'k8s-node');
    await selectByText(d.locator('#group-profile'), '64');
    await d.locator('#group-naming').fill('mst');
    await d.locator('#group-affinity-own').check();
    await expectHelp(page, 'group-affinity-hard', 'For Kubernetes control plane nodes: a hard rule only with at least one host more than nodes');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    expect((await mockState(token)).groups.find((x) => x.name === 'masters')!.affinity).toEqual({ rule: 'spread', enforcing: false, affinity_group_ids: [] });
  });

  test('use existing affinity groups of the cluster', async ({ page, openApp }) => {
    const token = await openApp('/groups', { scenario: 'affinity' });
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await d.locator('#group-affinity-existing').check();
    await expect(d.getByTestId('error-affinity')).toHaveText('Choose at least one affinity group');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    // those of Production only
    await expect(d.getByTestId('group-affinity-group').locator('label')).toHaveText(['batch-pack', 'web-spread']);
    await expect(d.getByTestId('group-affinity-group').getByTitle('on one host, soft rule')).toHaveText('batch-pack');
    await d.locator('#group-affinity-group-web-spread').check();
    await expectHelp(page, 'group-affinity-groups', 'web-spread: on different hosts, hard rule');
    await expect(d.getByTestId('warning-affinity-hosts')).toContainText('has 3 host(s), and the max size is 20');
    await shot(page, S, '05-dialog-existing');
    await d.locator('#group-affinity-group-batch-pack').check();
    await d.locator('#group-affinity-group-web-spread').uncheck();
    await expect(d.getByTestId('warning-affinity-hosts')).toHaveCount(0);
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    const st = await mockState(token);
    const pack = st.engineAffinityGroups.find((x) => x.name === 'batch-pack')!.id;
    expect(st.groups.find((x) => x.name === 'batch-workers')!.affinity).toEqual({ rule: null, enforcing: false, affinity_group_ids: [pack] });
    await page.getByTestId('link-batch-workers').click();
    await expect(page.getByTestId('group-affinity-existing')).toHaveText('batch-pack on one host, soft rule');

    // the affinity group the service keeps for k8s-masters is not offered to another group of its cluster
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Autoscaling groups' }).click();
    await selectRow(page, 'groups', 'k8s-workers');
    await page.getByTestId('action-edit').click();
    await d.locator('#group-affinity-existing').check();
    await expect(d.getByTestId('group-affinity-group').locator('label')).toHaveText(['k8s-spread']);
  });

  test('IDs when the engine does not give the affinity groups; the answer of the service', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'engine:listAffinityGroups', 403, 'Forbidden', 20);
    await openApp('/groups', { token });
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await d.locator('#group-affinity-existing').check();
    await d.locator('#group-affinity-group').fill('not-an-id');
    await expect(d.getByTestId('error-affinity')).toHaveText('Not an ID (00000000-0000-0000-0000-000000000000)');
    const other = (await mockState(token)).engineAffinityGroups.find((x) => x.name === 'k8s-spread')!.id;
    await d.locator('#group-affinity-group').fill(other);
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText(`the VMs are launched in has no affinity group ${other}`);
    await expect(d.getByTestId('dialog-error')).toContainText('422');
  });

  test('in Russian', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'affinity', locale: 'ru_RU' });
    await selectRow(page, 'groups', 'k8s-masters');
    await page.getByTestId('action-edit').click();
    await expectHelp(page, 'group-affinity-hard', 'Для мастеров Kubernetes');
    await shot(page, S, '06-dialog-ru', { hover: page.getByTestId('help-group-affinity-hard') });
  });
});
