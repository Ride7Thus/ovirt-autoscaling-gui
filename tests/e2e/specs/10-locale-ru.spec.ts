import { dialog, expect, selectRow, shot, test } from '../helpers/fixtures';

const S = '10-locale-ru';

test.describe('Russian', () => {
  test('pages and dialogs', async ({ page, openApp }) => {
    await openApp('/dashboard', { locale: 'ru_RU' });
    await expect(page.getByTestId('page-title')).toHaveText('Панель');
    await shot(page, S, '01-dashboard');

    await page.getByTestId('asg-nav').getByRole('link', { name: 'Группы автомасштабирования' }).click();
    await expect(page.getByTestId('list-groups')).toContainText('По метрикам');
    await shot(page, S, '02-groups');

    await selectRow(page, 'groups', 'web-frontend');
    await page.getByTestId('action-edit').click();
    await expect(dialog(page, 'group')).toContainText('Префикс имени ВМ');
    await shot(page, S, '03-group-dialog');
    await dialog(page, 'group').getByTestId('dialog-cancel').click();

    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-policies').click();
    await expect(page.getByTestId('list-policies')).toContainText('Загрузка CPU');
    await shot(page, S, '04-policies');

    await page.getByTestId('asg-nav').getByRole('link', { name: 'Инстансы' }).click();
    await selectRow(page, 'instances', 'batch-workers');
    await page.getByTestId('action-terminate').click();
    await expect(dialog(page, 'terminate')).toContainText('Сначала вывести из работы');
    await shot(page, S, '05-terminate-dialog');
  });
});
