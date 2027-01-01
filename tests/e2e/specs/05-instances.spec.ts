import { dialog, expect, expectHelp, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '05-instances';

test.describe('Instances', () => {
  test('list and search', async ({ page, openApp }) => {
    await openApp('/instances');
    const list = page.getByTestId('list-instances');
    await expect(list.getByRole('row')).toHaveCount(17);
    await expect(list.getByRole('row').filter({ hasText: 'Terminating:Wait' })).toContainText('k8s-workers');
    await expect(list.getByRole('row').filter({ hasText: 'Terminating' })).toHaveCount(2);
    const notice = list.getByRole('row').filter({ hasText: 'Termination notice' });
    await expect(notice).toContainText('in 1:35');
    await expect(notice).toContainText('web-frontend');
    await expect(list.getByTestId('instance-protected')).toHaveCount(1);
    // web-frontend launches version 2 now; one of its VMs still runs version 1
    const old = list.getByRole('row').filter({ hasText: 'not current' });
    await expect(old).toHaveCount(1);
    await expect(old).toContainText('web-frontend Version 1');
    await shot(page, S, '01-list');
    await page.getByTestId('search').locator('input').fill('host-04');
    await expect(list.getByRole('row')).toHaveCount(4);
    await shot(page, S, '02-list-search');
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/instances', { scenario: 'empty' });
    await expect(page.getByTestId('empty-state')).toContainText('No instances');
    await shot(page, S, '03-list-empty');
  });

  test('terminate gracefully with decrement: the termination notice first', async ({ page, openApp }) => {
    const token = await openApp('/instances');
    const row = await selectRow(page, 'instances', /web-.*InService(?!:)|InService(?!:).*web-/);
    await expect(row).not.toContainText('Termination notice');
    await page.getByTestId('action-terminate').click();
    const d = dialog(page, 'terminate');
    await expect(d.locator('#terminate-graceful')).toBeChecked();
    await expectHelp(page, 'terminate-graceful', 'gets the termination notice of the group (120 s)');
    await d.locator('#terminate-decrement').check();
    await expectHelp(page, 'terminate-decrement', 'Desired capacity of web-frontend: 3 → 2.');
    await expect(d.getByTestId('terminate-replacement')).toHaveCount(0);
    await shot(page, S, '04-terminate-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('is being terminated');
    // the mock sets the termination time from its own clock, not the page's
    await expect(page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Termination notice' })).toHaveCount(2);
    const st = await mockState(token);
    expect(st.groups.find((g) => g.name === 'web-frontend')!.desired_capacity).toBe(2);
    expect(st.instances.filter((i) => i.lifecycle_state === 'InService:TerminationNotice')).toHaveLength(2);
  });

  test('a terminating instance cannot be terminated again', async ({ page, openApp }) => {
    await openApp('/instances');
    await selectRow(page, 'instances', 'Terminating');
    await expect(page.getByTestId('action-terminate')).toBeDisabled();
  });

  test('details', async ({ page, openApp }) => {
    await openApp('/instances');
    const row = page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Pending' }).filter({ hasText: 'batch-workers' });
    await row.getByRole('link').first().click();
    await expect(page.getByTestId('page-title')).toHaveText(/^batch-/);
    const fields = page.getByTestId('fields');
    await expect(fields).toContainText('image_locked');
    await expect(fields).toContainText('batch-workers');
    await shot(page, S, '06-details');
    await page.getByTestId('action-terminate').click();
    await expect(dialog(page, 'terminate')).toBeVisible();
    await shot(page, S, '07-details-terminate');
  });

  test('every VM status has its own icon', async ({ page, openApp }) => {
    const known = [
      'up', 'down', 'wait_for_launch', 'powering_up', 'powering_down', 'reboot_in_progress', 'migrating', 'image_locked',
      'saving_state', 'restoring_state', 'suspended', 'paused', 'not_responding', 'image_illegal',
    ];
    const statuses = [...known, 'unknown', 'unassigned'];
    await page.route('**/api/engine/vms', async (route) => {
      const response = await route.fetch();
      const { vms } = (await response.json()) as { vms: { status: string }[] };
      await route.fulfill({ response, json: { vms: vms.map((v, i) => ({ ...v, status: statuses[i % statuses.length] })) } });
    });
    await openApp('/instances');
    const list = page.getByTestId('list-instances');
    const icon = async (status: string) => {
      const svg = list.locator(`[data-status="${status}"] svg`).first();
      await expect(svg).toBeVisible();
      return svg.evaluate((e) => e.innerHTML);
    };
    const question = await icon('unknown');
    expect(await icon('unassigned')).toBe(question);
    const icons = new Set([question]);
    for (const s of known) icons.add(await icon(s));
    expect(icons.size).toBe(known.length + 1);
    await shot(page, S, '08-vm-statuses');
  });
});
