import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '11-launch-templates';

test.describe('Launch templates', () => {
  test('list and search', async ({ page, openApp }) => {
    await openApp('/launch-templates');
    const list = page.getByTestId('list-launch-templates');
    await expect(list.getByRole('row')).toHaveCount(6);
    const web = list.getByRole('row').filter({ hasText: 'web-frontend' });
    await expect(web).toContainText('Web tier: nginx on RHEL 9');
    await expect(list.getByRole('row').filter({ hasText: 'windows-iis' })).toContainText('not used');
    await shot(page, S, '01-list');
    await page.getByTestId('search').locator('input').fill('k8s');
    await expect(list.getByRole('row')).toHaveCount(2);
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/launch-templates', { scenario: 'empty' });
    await expect(page.getByTestId('empty-state')).toContainText('No launch templates');
    await shot(page, S, '02-empty');
  });

  test('general: the template and its default version; the groups that use it', async ({ page, openApp }) => {
    await openApp('/launch-templates');
    await page.getByTestId('link-web-frontend').click();
    await expect(page.getByTestId('page-title')).toHaveText('web-frontend');
    const general = page.getByTestId('tab-content-general');
    await expect(general).toContainText('Default version (2)');
    await expect(general).toContainText('web-template — Production · 2 vCPU · 4 GiB');
    await expect(general).toContainText('nic1 → frontend (prod-frontend)');
    await expect(general).toContainText('Allow manual and automatic migration');
    await expect(general).toContainText('web-spread');
    await expect(general).toContainText('cloud-init');
    await expect(general.getByRole('link', { name: 'web-template' })).toHaveAttribute('href', '/ovirt-engine/webadmin/#templates-general;name=web-template');
    await expect(general.getByRole('link', { name: 'frontend', exact: true })).toHaveAttribute(
      'href',
      '/ovirt-engine/webadmin/#vnicProfiles-virtual_machines;name=frontend;dataCenter=Default;network=prod-frontend',
    );
    await shot(page, S, '03-general');

    // the keys are shown when asked for
    await expect(general).not.toContainText('ssh-ed25519');
    await general.getByTestId('ssh-keys-toggle').click();
    await expect(general.getByTestId('ssh-keys')).toContainText('admin@example.com');
    await general.getByTestId('ssh-keys-toggle').click();
    await expect(general).not.toContainText('ssh-ed25519');

    await page.getByTestId('tab-groups').click();
    const groups = page.getByTestId('list-lt-groups');
    await expect(groups.getByRole('row').filter({ hasText: 'web-frontend' })).toContainText('Default (now 2)');
  });

  test('versions: details, set as default, removal rules', async ({ page, openApp }) => {
    const token = await openApp('/launch-templates');
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-versions').click();
    const list = page.getByTestId('list-versions');
    await expect(list.getByRole('row')).toHaveCount(4);
    await expect(page.getByTestId('version-2')).toContainText('Default');
    await expect(page.getByTestId('version-3')).toContainText('Latest');
    await expect(list.getByRole('row').filter({ hasText: 'More memory' })).toContainText('4 vCPU · 8 GiB');
    await shot(page, S, '04-versions');

    await selectRow(page, 'versions', 'whoami page');
    await page.getByTestId('action-view').click();
    const view = page.getByRole('dialog').filter({ has: page.getByTestId('dialog-version-view') });
    await expect(view).toContainText('web-frontend, version 3');
    await expect(view).toContainText('{{ vm_name }} in {{ group }}');
    await expect(view).toContainText('prod-limited');
    await expect(view).toContainText('Lifecycle helper');
    await shot(page, S, '05-version-details');
    await view.getByTestId('dialog-cancel').click();

    // the version a VM was created with stays: the service refuses (the UI does not know)
    await selectRow(page, 'versions', 'First version');
    await page.getByTestId('action-remove-version').click();
    const remove = dialog(page, 'remove-version');
    await remove.getByTestId('dialog-ok').click();
    await expect(remove.getByTestId('dialog-error')).toContainText('Instances were created with version 1');
    await shot(page, S, '06-remove-version-refused');
    await remove.getByTestId('dialog-cancel').click();

    await selectRow(page, 'versions', 'whoami page');
    await page.getByTestId('action-set-default').click();
    const d = dialog(page, 'set-default');
    await expect(d.getByTestId('set-default-text')).toContainText('Make Version 3 — whoami page (Latest) the default.');
    await expect(d.getByTestId('set-default-text')).toContainText('from it: web-frontend.');
    await shot(page, S, '07-set-default');
    await d.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('toasts')).toContainText('Version 3 is the default of web-frontend now');
    await expect(page.getByTestId('version-3')).toContainText('Default');
    expect((await mockState(token)).launchTemplates.find((x) => x.name === 'web-frontend')).toMatchObject({ default_version: 3 });

    // the default version cannot be removed: the dialog says so before asking
    await page.getByTestId('action-remove-version').click();
    await expect(dialog(page, 'remove-version')).toContainText('The default version cannot be removed');
    await expect(dialog(page, 'remove-version').getByTestId('dialog-ok')).toBeDisabled();
  });

  test('compare two versions', async ({ page, openApp }) => {
    await openApp('/launch-templates');
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-compare').click();
    // the default with the latest version
    await expect(page.locator('#compare-a')).toHaveValue('2');
    await expect(page.locator('#compare-b')).toHaveValue('3');
    await expect(page.getByTestId('diff-count')).toHaveText('3 field(s) differ');
    await expect(page.getByTestId('diff-script')).toHaveAttribute('data-changed', 'true');
    await expect(page.getByTestId('diff-cpuProfile')).toHaveAttribute('data-changed', 'true');
    await expect(page.getByTestId('diff-cpu')).toHaveAttribute('data-changed', 'false');
    await expect(page.getByTestId('diff-lifecycleHelper')).toHaveAttribute('data-changed', 'false');
    await shot(page, S, '08-compare');

    // from the list: the selected version with the default one
    await page.getByTestId('tab-versions').click();
    await selectRow(page, 'versions', 'First version');
    await page.getByTestId('action-compare').click();
    await expect(page.locator('#compare-a')).toHaveValue('2');
    await expect(page.locator('#compare-b')).toHaveValue('1');
    await expect(page.getByTestId('diff-count')).toHaveText('6 field(s) differ');
    // the PF switch: its toggle covers the input
    await page.locator('label[for="compare-only"]').click();
    await expect(page.locator('#compare-only')).toBeChecked();
    await expect(page.getByTestId('version-diff').getByRole('row')).toHaveCount(7);
    await shot(page, S, '09-compare-only-changes');
  });

  test('new version from a version, with the engine objects', async ({ page, openApp }) => {
    const token = await openApp('/launch-templates');
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-versions').click();
    await selectRow(page, 'versions', 'More memory');
    await page.getByTestId('action-new-version').click();
    const d = dialog(page, 'version');
    await expect(d).toContainText('New version of web-frontend from version 2');
    await expect(d.locator('#version-template option:checked')).toHaveText('web-template — Production · 2 vCPU · 4 GiB');
    await expectHelp(page, 'version-template', 'OS type rhel_9x64: the engine initializes the VMs with cloud-init.');
    await d.locator('#version-description').fill('Two NICs, pinned to host-01');
    await shot(page, S, '10-new-version-general');

    await d.getByTestId('vtab-system').click();
    await expect(d.locator('#version-sizing-custom')).toBeChecked();
    await expect(d.locator('#version-cpu')).toHaveValue('4');
    await d.locator('#version-cpu').fill('6');
    // CPU profiles of the template's cluster only
    await expect(d.locator('#version-cpu-profile option')).toHaveText(['default of the cluster', 'prod-limited (Production)', 'Production (Production)']);
    await selectByText(d.locator('#version-cpu-profile'), 'prod-limited');
    await expect(d.locator('#version-disk')).toHaveValue('30');
    await shot(page, S, '11-new-version-system');

    await d.getByTestId('vtab-network').click();
    await expect(d.locator('#nic-name-0')).toHaveValue('nic1');
    await d.getByTestId('nic-add').click();
    await expect(d.locator('#nic-name-1')).toHaveValue('nic2');
    await expect(d.getByTestId('error-nics')).toHaveText('Every row needs a NIC name and a vNIC profile');
    await selectByText(d.locator('#nic-profile-1'), 'backend (prod-backend)');
    await shot(page, S, '12-new-version-network');

    await d.getByTestId('vtab-placement').click();
    await expect(d.locator('#placement-group-web-spread')).toBeChecked();
    await expect(d.locator('#placement-group-k8s-spread')).toHaveCount(0);
    await d.locator('#placement-host-host-01').check();
    await d.locator('#placement-label-ssd').check();
    await d.locator('#version-affinity').selectOption('pinned');
    await shot(page, S, '13-new-version-placement');

    await d.getByTestId('vtab-init').click();
    await expect(d.locator('#version-helper')).toBeChecked();
    await expectHelp(page, 'version-helper', 'cloud-init installs the lifecycle helper');
    await d.locator('#version-helper').uncheck();
    await expect(d.locator('#version-init')).toBeChecked();
    await expect(d.locator('#version-script')).toHaveValue(/nginx/);
    await d.locator('#version-script').fill('#cloud-config\nhostname: {{ hostname }}\n');
    await expect(d.getByTestId('error-script')).toHaveText('Unknown placeholder(s): hostname');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#version-script').fill('#cloud-config\nwrite_files:\n  - path: /etc/motd\n    content: "{{ vm_name }} of {{ group }}"\n');
    await d.getByTestId('nic-conf-add').click();
    await d.locator('#nic-conf-protocol-0').selectOption('static');
    await d.locator('#nic-conf-address-0').fill('10.0.0.5');
    await expect(d.getByTestId('error-nicConfs')).toHaveText('A static configuration needs an address and a netmask');
    await d.locator('#nic-conf-netmask-0').fill('255.255.255.0');
    await expect(d).toContainText('only a group of one VM can use it');
    await shot(page, S, '14-new-version-init');

    await d.getByTestId('vtab-properties').click();
    await d.getByTestId('prop-add').click();
    await d.locator('#prop-name-0').fill('sap_agent');
    await d.locator('#prop-value-0').fill('true');
    await shot(page, S, '15-new-version-properties');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Version 4 of web-frontend created');
    await expect(page.getByTestId('toasts')).toContainText('static address 10.0.0.5');
    await expect(page.getByTestId('version-4')).toContainText('Latest');

    const st = await mockState(token);
    const lt = st.launchTemplates.find((x) => x.name === 'web-frontend')!;
    const v4 = st.launchVersions.find((v) => v.launch_template_id === lt.id && v.version_number === 4)!;
    expect(v4).toMatchObject({
      description: 'Two NICs, pinned to host-01',
      cpu: 6,
      memory_gb: 8,
      disk_size_gb: 30,
      vnic_profiles: [{ nic: 'nic1' }, { nic: 'nic2' }],
      placement: { affinity: 'pinned', host_ids: [expect.any(String)], affinity_group_ids: [expect.any(String)], affinity_label_ids: [expect.any(String)] },
      custom_properties: [{ name: 'sap_agent', value: 'true' }],
      initialization: { timezone: 'Europe/Berlin', nic_configurations: [{ name: 'eth0', boot_protocol: 'static', address: '10.0.0.5', netmask: '255.255.255.0' }] },
      tags: { tier: 'web' },
      lifecycle_helper: false,
    });
  });

  test('new launch template sized by an instance type', async ({ page, openApp }) => {
    await openApp('/launch-templates');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'version');
    await expect(d).toContainText('New launch template');
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#lt-name').fill('web-frontend');
    await expect(d.getByTestId('error-name')).toHaveText('A launch template with this name exists');
    await d.locator('#lt-name').fill('api');
    await d.locator('#lt-description').fill('API servers');
    await selectByText(d.locator('#version-template'), 'batch-worker');
    await d.getByTestId('version-tag-add').click();
    await d.locator('#version-tag-key-0').fill('tier');
    await d.locator('#version-tag-value-0').fill('api');
    await d.getByTestId('vtab-system').click();
    await d.locator('#version-sizing-type').check();
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await selectByText(d.locator('#version-instance-type'), 'Large');
    await shot(page, S, '16-new-template');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('page-title')).toHaveText('api');
    await expect(page.getByTestId('toasts')).toContainText('Launch template api created');
    const general = page.getByTestId('tab-content-general');
    await expect(general).toContainText('Large (2 vCPU · 8 GiB)');
    await expect(general).toContainText('by the instance type');
    await expect(general).toContainText('tier=api');
  });

  test('the service checks a version against the engine', async ({ page, openApp }) => {
    await openApp('/launch-templates');
    await selectRow(page, 'launch-templates', 'batch-workers');
    await page.getByTestId('action-new-version').click();
    const d = dialog(page, 'version');
    await expect(d).toContainText('New version of batch-workers from version 1');
    await d.getByTestId('vtab-system').click();
    await d.locator('#version-disk').fill('10');
    await d.getByTestId('dialog-ok').click();
    await expect(d.getByTestId('dialog-error')).toContainText('disk_size_gb 10 is smaller than the boot disk of the template (40 GiB): disks only grow');
    await shot(page, S, '17-service-error');
  });

  test('edit, remove; a template a group uses stays', async ({ page, openApp }) => {
    const token = await openApp('/launch-templates');
    await selectRow(page, 'launch-templates', 'web-frontend');
    await page.getByTestId('action-remove').click();
    const blocked = dialog(page, 'remove-lt');
    await expect(blocked).toContainText('The launch template is used by: web-frontend.');
    await expect(blocked.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '18-remove-blocked');
    await blocked.getByTestId('dialog-cancel').click();

    await selectRow(page, 'launch-templates', 'windows-iis');
    await page.getByTestId('action-edit').click();
    const e = dialog(page, 'lt-edit');
    await e.locator('#lt-name').fill('windows-iis-2022');
    await e.locator('#lt-description').fill('');
    await e.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('toasts')).toContainText('Launch template windows-iis-2022 updated');
    expect((await mockState(token)).launchTemplates.find((x) => x.name === 'windows-iis-2022')).toMatchObject({ description: null });

    await selectRow(page, 'launch-templates', 'windows-iis-2022');
    await page.getByTestId('action-remove').click();
    const r = dialog(page, 'remove-lt');
    await expect(r).toContainText('All its 1 version(s) are removed with it.');
    await r.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('toasts')).toContainText('Launch template windows-iis-2022 removed');
    await expect(page.getByTestId('list-launch-templates').getByRole('row')).toHaveCount(5);
  });

  test('without the catalog lists the engine refuses, IDs are typed in', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'engine:listAffinityLabels', 403, 'Forbidden', 20);
    await openApp('/launch-templates', { token });
    await selectRow(page, 'launch-templates', 'k8s-node');
    await page.getByTestId('action-new-version').click();
    const d = dialog(page, 'version');
    await d.getByTestId('vtab-placement').click();
    // affinity groups of the version's cluster (Staging) are listed; labels take IDs
    await expect(d.locator('#placement-group-k8s-spread')).toBeChecked();
    await expect(d.locator('#placement-group-web-spread')).toHaveCount(0);
    await expect(d.locator('#placement-label')).toHaveAttribute('placeholder', 'IDs separated by commas');
    await expect(d.locator('#placement-label')).toHaveValue(/^[0-9a-f-]{36}$/);
    await shot(page, S, '19-placement-ids');
  });
});
