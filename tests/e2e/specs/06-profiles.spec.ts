import { dialog, expect, selectRow, shot, test } from '../helpers/fixtures';
import { mockState } from '../helpers/mock';

const S = '06-profiles';

test.describe('Cluster profiles', () => {
  test('list', async ({ page, openApp }) => {
    await openApp('/cluster-profiles');
    const list = page.getByTestId('list-profiles');
    await expect(list.getByRole('row')).toHaveCount(4);
    await expect(list.getByRole('row').filter({ hasText: '64 vCPU' })).toContainText('web-frontend');
    await expect(list.getByRole('row').filter({ hasText: '8 vCPU' })).toContainText('not used');
    await shot(page, S, '01-list');
  });

  test('empty', async ({ page, openApp }) => {
    await openApp('/cluster-profiles', { scenario: 'empty' });
    await expect(page.getByTestId('empty-state')).toContainText('No cluster profiles');
    await shot(page, S, '02-list-empty');
  });

  test('create and edit', async ({ page, openApp }) => {
    const token = await openApp('/cluster-profiles');
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'profile');
    await d.locator('#profile-cpu').fill('32');
    await d.locator('#profile-ram').fill('128');
    await shot(page, S, '03-new-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('Cluster profile 32 vCPU · 128 GiB created');

    await selectRow(page, 'profiles', '16 vCPU');
    await page.getByTestId('action-edit').click();
    const e = dialog(page, 'profile');
    await expect(e).toContainText('Used by: k8s-workers, legacy-api.');
    await shot(page, S, '04-edit-dialog');
    await e.locator('#profile-ram').fill('96');
    await e.getByTestId('dialog-ok').click();
    await expect(e).toBeHidden();
    const st = await mockState(token);
    expect(st.profiles.map((p) => `${p.cpu_max}/${p.ram_max}`).sort()).toEqual(['16/96', '32/128', '64/256', '8/16']);
  });

  test('remove: an unused one goes, a used one is blocked', async ({ page, openApp }) => {
    await openApp('/cluster-profiles');
    await selectRow(page, 'profiles', '64 vCPU');
    await page.getByTestId('action-remove').click();
    const b = dialog(page, 'remove-profile');
    await expect(b.getByTestId('remove-blocked')).toContainText('web-frontend, batch-workers');
    await expect(b.getByTestId('dialog-ok')).toBeDisabled();
    await shot(page, S, '05-remove-blocked');
    await b.getByTestId('dialog-cancel').click();

    await selectRow(page, 'profiles', '8 vCPU');
    await page.getByTestId('action-remove').click();
    await dialog(page, 'remove-profile').getByTestId('dialog-ok').click();
    await expect(page.getByTestId('list-profiles').getByRole('row')).toHaveCount(3);
  });
});
