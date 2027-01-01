import { dialog, expect, expectHelp, selectRow, shot, test } from '../helpers/fixtures';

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
    await expect(dialog(page, 'terminate')).toContainText('Штатно');
    await shot(page, S, '05-terminate-dialog');
    await dialog(page, 'terminate').getByTestId('dialog-cancel').click();

    // the termination notice counts down in Russian too
    await expect(page.getByTestId('list-instances').getByRole('row').filter({ hasText: 'Предупреждён об удалении' })).toContainText('через 1:35');

    await page.getByTestId('asg-nav').getByRole('link', { name: 'Получатели уведомлений' }).click();
    await expect(page.getByTestId('list-targets')).toContainText('Вебхук');
    await shot(page, S, '08-targets');
    await page.getByTestId('asg-nav').getByRole('link', { name: 'Группы автомасштабирования' }).click();
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-lifecycle-hooks').click();
    await page.getByTestId('hook-new').click();
    await expect(dialog(page, 'hook')).toContainText('Результат по умолчанию');
    await shot(page, S, '09-hook-dialog');
    await dialog(page, 'hook').getByTestId('dialog-cancel').click();

    await page.getByTestId('asg-nav').getByRole('link', { name: 'Шаблоны запуска' }).click();
    await expect(page.getByTestId('list-launch-templates')).toContainText('Версия по умолчанию');
    await page.getByTestId('link-web-frontend').click();
    await page.getByTestId('tab-compare').click();
    await expect(page.getByTestId('diff-count')).toHaveText('Различаются полей: 3');
    await shot(page, S, '06-launch-template-compare');
    await page.getByTestId('tab-versions').click();
    await page.getByTestId('action-new-version').click();
    const v = dialog(page, 'version');
    await v.getByTestId('vtab-init').click();
    await expectHelp(page, 'version-script', 'Подстановки: {{ vm_name }}');
    await shot(page, S, '07-version-dialog-init');
  });
});
