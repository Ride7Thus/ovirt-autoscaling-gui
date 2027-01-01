import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '15-group-networks';

// web-frontend: nic1 on prod-frontend with web-http and ssh-admin; before, it was on
// prod-backend and its VM of version 1 still is
test.describe('Group networks', () => {
  test('networks, profiles and a VM on a former network', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('group-network-nic1')).toHaveText('nic1 → prod-frontend: web-httpssh-admin');
    const profiles = page.getByTestId('group-vnic-profiles');
    await expect(profiles.getByTestId('group-vnic-profile-current-nic1')).toHaveText('asg-web-frontend-nic1 (prod-frontend) 3 instance(s)');
    await expect(profiles.getByTestId('group-vnic-profile-former-nic1')).toHaveText('asg-web-frontend-nic1 (prod-backend) 1 instance(s) former');
    await shot(page, S, '01-general');

    await page.getByTestId('tab-instances').click();
    const list = page.getByTestId('list-group-instances');
    await expect(list.getByTestId('instance-network-old')).toHaveCount(1);
    await expect(list.getByRole('row').filter({ has: page.getByTestId('instance-network-old') })).toContainText('Version 1');
    await shot(page, S, '02-instances-former-network', { hover: list.getByTestId('instance-network-old') });

    await list.getByRole('row').filter({ has: page.getByTestId('instance-network-old') }).getByRole('link').first().click();
    await expect(page.getByTestId('instance-vnic-profiles')).toHaveText('nic1: asg-web-frontend-nic1 former network');
  });

  test('a group without networks takes the profiles of its launch template', async ({ page, openApp }) => {
    await openApp('/groups');
    await page.getByTestId('link-batch-workers').click();
    await expect(page.getByTestId('fields')).toContainText('as the launch template');
    await expect(page.getByTestId('group-vnic-profiles')).toHaveCount(0);
  });

  test('edit the networks: security groups on an external network only', async ({ page, openApp }) => {
    const token = await openApp('/groups');
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await expect(d.getByTestId('group-nic-editor').locator('input')).toHaveCount(0);
    await expectHelp(page, 'group-nics', 'None: the VMs get the vNIC profiles of the launch template');
    await d.getByTestId('group-nic-add').click();
    await expect(d.locator('#group-nic-name-0')).toHaveValue('nic1');
    await expect(d.getByTestId('error-nics')).toHaveText('Every row needs a NIC name and a network');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    // a name of two data centers gets the data center
    await expect(d.locator('#group-nic-network-0 option')).toHaveText([
      'Choose a network',
      'ovirtmgmt — Default',
      'ovirtmgmt — Edge',
      'prod-backend (external)',
      'prod-frontend (external)',
      'staging-net (external)',
    ]);

    // an internal network takes no security groups
    await selectByText(d.locator('#group-nic-network-0'), 'ovirtmgmt');
    await expect(d.getByTestId('group-nic-sg-cell-0')).toHaveText('Not an external network: no security groups');
    await selectByText(d.locator('#group-nic-network-0'), 'prod-backend');
    await d.locator('#group-nic-sg-0-web-http').check();
    await d.locator('#group-nic-sg-0-db-clients').check();
    await d.getByTestId('group-nic-add').click();
    await d.locator('#group-nic-name-1').fill('nic1');
    await selectByText(d.locator('#group-nic-network-1'), 'prod-frontend');
    await expect(d.getByTestId('error-nics')).toHaveText('The NIC nic1 is given twice');
    await shot(page, S, '03-edit-dialog-duplicate');
    await d.locator('#group-nic-name-1').fill('nic2');
    await expect(d.getByTestId('error-nics')).toHaveCount(0);
    await shot(page, S, '04-edit-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();

    const st = await mockState(token);
    const id = (name: string) => st.engineNetworks.find((x) => x.name === name)!.id;
    const sg = (name: string) => st.provider.security_groups.find((x) => x.name === name)!.id;
    expect(st.groups.find((x) => x.name === 'batch-workers')!.network_interfaces).toEqual([
      { nic: 'nic1', network_id: id('prod-backend'), security_group_ids: [sg('web-http'), sg('db-clients')] },
      { nic: 'nic2', network_id: id('prod-frontend'), security_group_ids: null },
    ]);
    await page.getByTestId('link-batch-workers').click();
    await expect(page.getByTestId('group-network-nic1')).toHaveText('nic1 → prod-backend: web-httpdb-clients');
    await expect(page.getByTestId('group-network-nic2')).toHaveText('nic2 → prod-frontend: default security group');
    await expect(page.getByTestId('group-vnic-profile-current-nic2')).toHaveText('asg-batch-workers-nic2 (prod-frontend) 0 instance(s)');

    // no NICs: back on the profiles of the launch template
    await page.getByTestId('action-edit').click();
    await d.getByTestId('group-nic-remove-1').click();
    await d.getByTestId('group-nic-remove-0').click();
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    expect((await mockState(token)).groups.find((x) => x.name === 'batch-workers')!.network_interfaces).toEqual([]);
    await expect(page.getByTestId('fields')).toContainText('as the launch template');
  });

  test('the service checks the network against the cluster of the VMs', async ({ page, openApp }) => {
    await openApp('/groups');
    await selectRow(page, 'groups', 'batch-workers');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    await d.getByTestId('group-nic-add').click();
    // staging-net is attached to the cluster Staging, the VMs start in Production
    await selectByText(d.locator('#group-nic-network-0'), 'staging-net');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText(/nic1: network staging-net is not attached to the cluster [0-9a-f-]{36} the VMs are launched in/);
    await expect(d.getByTestId('dialog-error')).toContainText('422');
    await shot(page, S, '05-not-attached');
  });

  test('IDs when the engine and the provider do not give their lists', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'engine:listNetworks', 403, 'Forbidden', 5);
    await injectFault(token, 'provider:listSecurityGroups', 500, 'Injected failure', 5);
    await openApp('/groups', { token });
    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-edit').click();
    const d = dialog(page, 'group');
    const st = await mockState(token);
    const sg = (name: string) => st.provider.security_groups.find((x) => x.name === name)!.id;
    await expect(d.locator('#group-nic-network-0')).toHaveValue(st.engineNetworks.find((x) => x.name === 'prod-frontend')!.id);
    await expect(d.locator('#group-nic-sg-0')).toHaveValue(`${sg('web-http')}, ${sg('ssh-admin')}`);
    await d.locator('#group-nic-sg-0').fill('not-an-id');
    await expect(d.getByTestId('error-nics')).toHaveText('Not an ID (00000000-0000-0000-0000-000000000000)');
    await shot(page, S, '06-ids');
  });
});
