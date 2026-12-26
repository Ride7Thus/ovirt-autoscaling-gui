import { expect, shot, test } from '../helpers/fixtures';
import { injectFault, newSession } from '../helpers/mock';

const S = '09-errors';

test.describe('service errors', () => {
  test('the service error message with retry', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'asg:list_groups', 502, 'The engine is not reachable: connection refused', 2);
    await openApp('/groups', { token });
    const alert = page.getByTestId('error-alert');
    await expect(alert).toContainText('connection refused');
    await expect(alert).toContainText('Error 502');
    await shot(page, S, '01-list-error-502');
    await alert.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('list-groups')).toContainText('web-frontend');
  });

  test('without the engine API the template is typed in and names fall back', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'engine:listTemplates', 503, 'Service Unavailable', 5);
    await injectFault(token, 'engine:listVms', 503, 'Service Unavailable', 5);
    await openApp('/groups', { token });
    await expect(page.getByTestId('list-groups')).toContainText('web-frontend');
    await page.getByTestId('action-new').click();
    await expect(page.locator('#group-template')).toHaveAttribute('placeholder', '00000000-0000-0000-0000-000000000000');
    await expect(page.getByRole('dialog')).toContainText('The engine API is not available: enter the template ID.');
    await shot(page, S, '02-no-engine-template-id');
  });
});
