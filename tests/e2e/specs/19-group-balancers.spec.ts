import type { Page } from '@playwright/test';
import { dialog, expect, expectHelp, selectByText, selectRow, shot, test } from '../helpers/fixtures';
import { injectFault, mockState, newSession } from '../helpers/mock';

const S = '19-group-balancers';

async function tab(page: Page, group: string) {
  await page.getByTestId(`link-${group}`).click();
  await expect(page.getByTestId('page-title')).toHaveText(group);
  await page.getByTestId('tab-load-balancing').click();
}

// scenario balancers: ovirt-loadbalancing-provider with certificates, shop has an application load
// balancer, dns a network one in error
test.describe('Load balancers of groups', () => {
  test('an application load balancer: address, state, listeners; its pool follows it', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'balancers' });
    await page.getByTestId('link-shop').click();
    await expect(page.getByTestId('group-balancer')).toHaveText('Active 10.10.0.200');
    await shot(page, S, '01-group-general');

    await page.getByTestId('group-balancer').click();
    const card = page.getByTestId('balancer');
    await expect(card).toContainText('asg-shop');
    await expect(card).toContainText('Application (HTTP, HTTPS)');
    await expect(card.getByTestId('balancer-listeners')).toContainText('HTTP 80 → 8080');
    await expect(card.getByTestId('balancer-listeners')).toContainText('HTTPS 443 → 8080 shop-tls');
    await expect(card).toContainText('Least connections');
    await expect(card).toContainText('HTTP /healthz (200), every 10 s');
    await expect(page.getByTestId('balancer-new')).toHaveCount(0);
    const list = page.getByTestId('list-load-balancers');
    await expect(list.getByRole('row')).toHaveCount(2);
    // it is not in the UI of ovirt-provider-ovn
    await expect(list.getByRole('link', { name: 'asg-shop' })).toHaveCount(0);
    await selectRow(page, 'load-balancers', 'HTTP-8080');
    await expect(page.getByTestId('lb-edit')).toBeDisabled();
    await expect(page.getByTestId('lb-detach')).toBeDisabled();
    await shot(page, S, '02-tab');

    // a group is attached to the pools of a managed load balancer by its service only
    await page.getByTestId('lb-attach').click();
    await expect(dialog(page, 'lb-attach').locator('#lb-lb option')).toHaveText(['Choose a load balancer', 'api-lb — 10.20.0.10', 'web-lb — 10.10.0.10']);
  });

  test('an error of a network load balancer', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'balancers' });
    await tab(page, 'dns');
    await expect(page.getByTestId('balancer-error')).toContainText('the service keeps trying');
    await expect(page.getByTestId('balancer-error')).toContainText('HTTP 409 Port 53 is taken');
    await expect(page.getByTestId('balancer-listeners')).toContainText('UDP 53 → 53');
    await shot(page, S, '03-error');
  });

  test('create one for a group, with HTTPS', async ({ page, openApp }) => {
    const token = await openApp('/groups', { scenario: 'balancers' });
    await tab(page, 'batch-workers');
    await page.getByTestId('balancer-new').click();
    const d = dialog(page, 'balancer');
    const ok = d.getByTestId('dialog-ok');
    await expect(d.locator('#balancer-application')).toBeChecked();
    await expect(ok).toBeDisabled();
    await expectHelp(page, 'balancer-network', 'The VMs see the addresses of the clients');
    await selectByText(d.locator('#balancer-subnet'), 'frontend-v4');
    await expect(ok).toBeEnabled();

    await d.getByTestId('balancer-listener-add').click();
    await expect(d.getByTestId('error-balancer-listeners')).toContainText('from 1 to 65535');
    await d.locator('#balancer-port-1').fill('80');
    await expect(d.getByTestId('error-balancer-listeners')).toHaveText('Every port may be given once');
    await d.locator('#balancer-port-1').fill('443');
    await d.locator('#balancer-protocol-1').selectOption('HTTPS');
    await expect(d.getByTestId('error-balancer-listeners')).toHaveText('HTTPS needs a certificate');
    // not the one Kubernetes manages
    await expect(d.locator('#balancer-certificate-1 option')).toHaveCount(3);
    await selectByText(d.locator('#balancer-certificate-1'), 'wildcard');
    await expect(d.getByTestId('error-balancer-listeners')).toHaveCount(0);

    await d.locator('#balancer-path').fill('healthz');
    await expect(d.getByTestId('error-balancer-path')).toBeVisible();
    await d.locator('#balancer-path').fill('/healthz');
    await d.locator('#balancer-codes').fill('ok');
    await expect(d.getByTestId('error-balancer-codes')).toBeVisible();
    await d.locator('#balancer-codes').fill('200-299');
    await d.locator('#balancer-timeout').fill('11');
    await expect(d.getByTestId('error-balancer-times')).toContainText('must not be more than the interval');
    await d.locator('#balancer-timeout').fill('5');
    await shot(page, S, '04-new-dialog');
    await ok.click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('toasts')).toContainText('The load balancer of batch-workers is being created');
    await expect(page.getByTestId('toasts')).toContainText('No NIC of the group has security groups');
    await expect(page.getByTestId('balancer')).toContainText('No node serves yet');
    await expect(page.locator('[data-balancer-state="Creating"]')).toBeVisible();
    await shot(page, S, '05-creating');

    const st = await mockState(token);
    const certificate = st.provider.certificates.find((x) => x.name === 'wildcard')!.id;
    expect(st.groups.find((x) => x.name === 'batch-workers')!.load_balancer).toMatchObject({
      type: 'application',
      algorithm: 'ROUND_ROBIN',
      listeners: [
        { protocol: 'HTTP', port: 80, target_port: 80, certificate_id: null },
        { protocol: 'HTTPS', port: 443, target_port: 80, certificate_id: certificate },
      ],
      health_check: { type: 'HTTP', path: '/healthz', expected_codes: '200-299', interval: 10, timeout: 5 },
      deregistration_delay: 300,
    });
  });

  test('edit it: the type and the subnet stay; remove it', async ({ page, openApp }) => {
    const token = await openApp('/groups', { scenario: 'balancers' });
    await tab(page, 'shop');
    await page.getByTestId('balancer-edit').click();
    const d = dialog(page, 'balancer');
    await expect(d.locator('#balancer-network')).toBeDisabled();
    await expect(d.getByTestId('balancer-subnet')).toHaveText('frontend-v4 10.10.0.0/24 — prod-frontend');
    await expect(d.locator('#balancer-certificate-1 option:checked')).toContainText('shop-tls');
    await d.locator('#balancer-target-0').fill('9090');
    await d.locator('#balancer-check').selectOption('none');
    // shop checks the health in load balancers
    await expect(d.getByTestId('warning-balancer-check')).toBeVisible();
    await d.locator('#balancer-check').selectOption('TCP');
    await shot(page, S, '06-edit-dialog');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    await expect(page.getByTestId('balancer-listeners')).toContainText('HTTP 80 → 9090');
    await expect(page.getByTestId('list-load-balancers').getByRole('row')).toHaveCount(3);
    expect((await mockState(token)).groups.find((x) => x.name === 'shop')!.load_balancer).toMatchObject({ algorithm: 'LEAST_CONNECTIONS', health_check: { type: 'TCP', path: null }, deregistration_delay: 120 });

    await page.getByTestId('balancer-remove').click();
    const r = dialog(page, 'balancer-remove');
    await expect(r).toContainText('asg-shop (10.10.0.200)');
    await expect(r).toContainText('no new connections from it for 2 min');
    await shot(page, S, '07-remove');
    await r.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('balancer-former')).toContainText('asg-shop (10.10.0.200) is being deleted');
    await expect(page.getByTestId('balancer-new')).toBeVisible();
    await shot(page, S, '08-deleting');
  });

  test('a new group with a load balancer; it goes with the group', async ({ page, openApp }) => {
    const token = await openApp('/groups', { scenario: 'balancers' });
    await page.getByTestId('action-new').click();
    const d = dialog(page, 'group');
    await d.locator('#group-name').fill('portal');
    await selectByText(d.locator('#group-lt'), 'legacy-api');
    await d.locator('#group-profile').selectOption({ index: 1 });
    await d.locator('#group-naming').fill('portal');
    await expect(d.locator('#group-balancer-none')).toBeChecked();
    await expect(d.getByTestId('dialog-ok')).toBeEnabled();
    await d.locator('#group-balancer-own').check();
    await expect(d.getByTestId('dialog-ok')).toBeDisabled();
    await d.locator('#balancer-network').check();
    await expect(d.locator('#balancer-protocol-0')).toHaveValue('TCP');
    await expect(d.locator('#balancer-check')).toHaveValue('TCP');
    await expect(d.locator('#balancer-algorithm')).toHaveCount(0);
    await selectByText(d.locator('#balancer-subnet'), 'backend-v4');
    await shot(page, S, '09-new-group');
    await d.getByTestId('dialog-ok').click();
    await expect(d).toBeHidden();
    const st = await mockState(token);
    const g = st.groups.find((x) => x.name === 'portal')!;
    expect(g.load_balancer).toMatchObject({ type: 'network', algorithm: null, listeners: [{ protocol: 'TCP', port: 80, target_port: 80, certificate_id: null }], health_check: { type: 'TCP', path: null, expected_codes: null } });
    expect(st.groupBalancers.find((x) => x.group === g.id)).toMatchObject({ name: 'asg-portal', state: 'Active' });

    await page.goto(page.url().replace(/#.*/, '#/groups'));
    await selectRow(page, 'groups', 'shop');
    await page.getByTestId('action-remove').click();
    await expect(dialog(page, 'remove-group').getByTestId('remove-balancer')).toContainText('Its load balancer asg-shop is deleted with it');
    await shot(page, S, '10-remove-group');
  });

  test('with ovirt-provider-ovn only network load balancers; IDs without the catalog', async ({ page, openApp }) => {
    await openApp('/groups');
    await tab(page, 'batch-workers');
    await page.getByTestId('balancer-new').click();
    const d = dialog(page, 'balancer');
    await expect(d.locator('#balancer-application')).toBeDisabled();
    await expect(d.locator('#balancer-network')).toBeChecked();
    await expect(d.getByTestId('warning-balancer-application')).toContainText('need ovirt-loadbalancing-provider');
    await shot(page, S, '11-network-only');

    const token = await newSession('balancers');
    await injectFault(token, 'provider:createToken', 500, 'Injected failure', 20);
    const other = await page.context().newPage();
    await other.addInitScript((t) => sessionStorage.setItem('asg-ui.token', t), token);
    await other.goto(page.url().replace(/#.*/, '#/groups'));
    await tab(other, 'batch-workers');
    await other.getByTestId('balancer-new').click();
    const ids = dialog(other, 'balancer');
    await expect(ids.locator('#balancer-application')).toBeEnabled();
    await ids.locator('input#balancer-subnet').fill('frontend');
    await expect(ids.getByTestId('error-balancer-subnet')).toHaveText('A UUID');
    await other.close();
  });

  test('only HTTP while ovirt-loadbalancing-provider has no certificates', async ({ page, openApp }) => {
    const token = await newSession('balancers');
    await injectFault(token, 'provider:listCertificates', 404, 'Incorrect path: /v1/certificates', 20);
    await openApp('/groups', { token });
    await tab(page, 'batch-workers');
    await page.getByTestId('balancer-new').click();
    const d = dialog(page, 'balancer');
    await expect(d.locator('#balancer-application')).toBeChecked();
    await expect(d.locator('#balancer-protocol-0 option', { hasText: 'HTTPS' })).toBeDisabled();
    await expectHelp(page, 'balancer-listeners', 'has no HTTPS yet');
  });

  test('in Russian', async ({ page, openApp }) => {
    await openApp('/groups', { scenario: 'balancers', locale: 'ru_RU' });
    await tab(page, 'shop');
    await expect(page.getByTestId('balancer')).toContainText('Балансировщик группы');
    await shot(page, S, '12-tab-ru');
    await page.getByTestId('balancer-edit').click();
    await expect(dialog(page, 'balancer')).toContainText('Подсеть адреса');
    await shot(page, S, '13-dialog-ru');
  });
});
