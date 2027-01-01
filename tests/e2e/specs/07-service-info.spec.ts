import { expect, shot, test } from '../helpers/fixtures';
import { injectFault, newSession } from '../helpers/mock';

const S = '07-service-info';

test.describe('Service info', () => {
  test('service, controller and UI', async ({ page, openApp }) => {
    await openApp('/service');
    const backend = page.getByTestId('service-backend');
    await expect(page.getByTestId('controller-state')).toContainText('Healthy');
    await expect(backend).toContainText('prometheus');
    await expect(backend).toContainText('1 min');
    const ui = page.getByTestId('service-ui');
    await expect(ui).toContainText('0.1.0-test');
    await expect(ui).toContainText('1a2b3c4');
    await expect(page.getByTestId('engine-state')).toContainText('available (5 templates)');
    await expect(page.getByTestId('engine-user')).toHaveText('ovirt-autoscaling@internal');
    await expect(page.getByTestId('engine-user-admin')).toHaveCount(0);
    await shot(page, S, '01-service-info');
  });

  test('the service works as the engine administrator', async ({ page, openApp }) => {
    await openApp('/service', { scenario: 'admin-user' });
    await expect(page.getByTestId('engine-user')).toHaveText('admin@internal');
    await expect(page.getByTestId('engine-user-admin')).toContainText('ovirt-autoscaling-setup engine-user');
    await shot(page, S, '05-engine-admin');
  });

  test('DWH metrics', async ({ page, openApp }) => {
    await openApp('/service', { scenario: 'dwh' });
    await expect(page.getByTestId('service-backend')).toContainText('dwh');
    await expect(page.getByTestId('service-backend')).toContainText('2 min');
    await shot(page, S, '02-dwh');
  });

  test('standby controller', async ({ page, openApp }) => {
    await openApp('/service', { scenario: 'standby' });
    await expect(page.getByTestId('service-backend').getByRole('definition').nth(2)).toHaveText('No');
    await shot(page, S, '03-standby');
  });

  test('engine API not reachable', async ({ page, openApp }) => {
    const token = await newSession();
    await injectFault(token, 'engine:listTemplates', 503, 'Service Unavailable', 5);
    await openApp('/service', { token });
    await expect(page.getByTestId('engine-state')).toContainText('not reachable');
    await shot(page, S, '04-engine-error');
  });

  test('engine API and provider not configured', async ({ page, openApp }) => {
    await page.route('**/api/capabilities', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), engine: false, provider: false } });
    });
    await openApp('/service');
    await expect(page.getByTestId('engine-state')).toContainText('not configured');
    await expect(page.getByTestId('service-ui').locator('[data-status="off"]')).toHaveCount(2);
    await shot(page, S, '06-not-configured');
  });
});
