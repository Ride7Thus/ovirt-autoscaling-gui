// The load balancer the service makes for a group and deletes with it (load_balancer), like
// "Attach to a new load balancer" of AWS: its form, in the dialog of a new group and on the Load
// balancing tab, and the card with its address and state. Application load balancers and
// certificates are of ovirt-loadbalancing-provider: the catalog tells whether it is there.
import { Alert, FlexItem, FormSection, FormSelect, FormSelectOption, TextInput, Title } from '@patternfly/react-core';
import { useState, type ReactNode } from 'react';
import type { Group, GroupBalancer, GroupLoadBalancer, LoadBalancerListener } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, type useProviderCatalog } from '../../app/data';
import { formatDate } from '../../app/format';
import { Mono, Muted, Tag } from '../../components/Bits';
import { Fields } from '../../components/Details';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { EngineSelect } from '../../components/EngineFields';
import { NamedText } from '../../components/External';
import { FormGroup, Radio } from '../../components/Help';
import { useNotify } from '../../components/Notifications';
import { RowsEditor, rowId } from '../../components/RowsEditor';
import { useT, type T } from '../../i18n';
import { duration } from './Hooks';
import { digits, fieldError, fieldWarning, isInt, Narrow, UUID_RE } from './fields';

type Catalog = ReturnType<typeof useProviderCatalog>;
type Protocol = LoadBalancerListener['protocol'];
type CheckKind = 'none' | 'TCP' | 'HTTP';

interface ListenerRow {
  id: number;
  protocol: Protocol;
  port: string;
  targetPort: string;
  certificateId: string;
}

export interface BalancerState {
  on: boolean;
  type: GroupLoadBalancer['type'];
  subnetId: string;
  /** '': the same subnet */
  memberSubnetId: string;
  listeners: ListenerRow[];
  algorithm: NonNullable<GroupLoadBalancer['algorithm']>;
  check: CheckKind;
  path: string;
  codes: string;
  interval: string;
  timeout: string;
  healthy: string;
  unhealthy: string;
  delay: string;
}

const PROTOCOLS: Record<GroupLoadBalancer['type'], Protocol[]> = { application: ['HTTP', 'HTTPS'], network: ['TCP', 'UDP'] };

export function balancerState(b?: GroupLoadBalancer | null): BalancerState {
  const h = b?.health_check;
  return {
    on: !!b,
    type: b?.type ?? 'application',
    subnetId: b?.subnet_id ?? '',
    memberSubnetId: b?.member_subnet_id ?? '',
    listeners: (b?.listeners ?? [{ protocol: 'HTTP', port: 80, target_port: 80 } as LoadBalancerListener]).map((l) => ({
      id: rowId(),
      protocol: l.protocol,
      port: String(l.port),
      targetPort: String(l.target_port),
      certificateId: l.certificate_id ?? '',
    })),
    algorithm: b?.algorithm ?? 'ROUND_ROBIN',
    // a new one checks the VMs: without a check those that do not answer get traffic too
    check: b ? (h?.type ?? (h ? 'TCP' : 'none')) : 'HTTP',
    path: h?.path ?? '/',
    codes: h?.expected_codes ?? '200',
    interval: String(h?.interval ?? 10),
    timeout: String(h?.timeout ?? 5),
    healthy: String(h?.healthy_threshold ?? 3),
    unhealthy: String(h?.unhealthy_threshold ?? 3),
    delay: String(b?.deregistration_delay ?? 300),
  };
}

/** The setting as the API takes it. */
export function balancerSetting(s: BalancerState): GroupLoadBalancer | null {
  if (!s.on) return null;
  const application = s.type === 'application';
  return {
    type: s.type,
    subnet_id: s.subnetId,
    member_subnet_id: s.memberSubnetId || null,
    listeners: s.listeners.map((l) => ({
      protocol: l.protocol,
      port: Number(l.port),
      target_port: Number(l.targetPort),
      certificate_id: l.protocol === 'HTTPS' ? l.certificateId : null,
    })),
    algorithm: application ? s.algorithm : null,
    health_check:
      s.check === 'none'
        ? null
        : {
            type: s.check,
            path: s.check === 'HTTP' ? s.path.trim() : null,
            expected_codes: s.check === 'HTTP' ? s.codes.trim() : null,
            interval: Number(s.interval),
            timeout: Number(s.timeout),
            healthy_threshold: Number(s.healthy),
            unhealthy_threshold: Number(s.unhealthy),
          },
    deregistration_delay: Number(s.delay),
  };
}

const inRange = (v: string, min: number, max: number) => isInt(v) && Number(v) >= min && Number(v) <= max;

export interface BalancerErrors {
  subnet?: string;
  memberSubnet?: string;
  listeners?: string;
  path?: string;
  codes?: string;
  times?: string;
  thresholds?: string;
  delay?: string;
}

/** The checks of GroupLoadBalancer and of its parts. */
export function balancerErrors(s: BalancerState, t: T): BalancerErrors {
  if (!s.on) return {};
  const ports = s.listeners.map((l) => `${l.protocol === 'UDP'}:${Number(l.port)}`);
  const http = s.check === 'HTTP';
  return {
    subnet: !s.subnetId ? t('balancer.chooseSubnet') : !UUID_RE.test(s.subnetId) ? t('lb.uuid') : undefined,
    memberSubnet: s.memberSubnetId && !UUID_RE.test(s.memberSubnetId) ? t('lb.uuid') : undefined,
    listeners: !s.listeners.length
      ? t('balancer.listenerRequired')
      : s.listeners.some((l) => !inRange(l.port, 1, 65535) || !inRange(l.targetPort, 1, 65535))
        ? t('balancer.portsRange')
        : new Set(ports).size < ports.length
          ? t('balancer.portTwice')
          : s.listeners.some((l) => l.protocol === 'HTTPS' && !UUID_RE.test(l.certificateId))
            ? t('balancer.certificateRequired')
            : undefined,
    path: http && !/^\/\S*$/.test(s.path.trim()) ? t('balancer.pathBad') : undefined,
    codes: http && !/^\d{3}(-\d{3}|(,\d{3})*)$/.test(s.codes.trim()) ? t('balancer.codesBad') : undefined,
    times:
      s.check === 'none'
        ? undefined
        : !inRange(s.interval, 1, 3600) || !inRange(s.timeout, 1, 3600)
          ? t('balancer.timesRange')
          : Number(s.timeout) > Number(s.interval)
            ? t('balancer.timeoutMore')
            : undefined,
    thresholds: s.check !== 'none' && (!inRange(s.healthy, 1, 10) || !inRange(s.unhealthy, 1, 10)) ? t('balancer.thresholdsRange') : undefined,
    delay: !inRange(s.delay, 0, 3600) ? t('lb.delayRange') : undefined,
  };
}

/** Certificates and application load balancers need ovirt-loadbalancing-provider. */
const canApplication = (c: Catalog) => !c.data || c.data.applicationLoadBalancers;
const canHttps = (c: Catalog) => !c.data || c.data.httpsListeners;

/** Turning it on proposes what can be made here. */
export function switchedOn(s: BalancerState, c: Catalog): BalancerState {
  const next = { ...s, on: true };
  return s.type === 'application' && !canApplication(c) ? ofType(next, 'network') : next;
}

/** Another type has other protocols; the ports stay. */
function ofType(s: BalancerState, type: GroupLoadBalancer['type']): BalancerState {
  const [protocol] = PROTOCOLS[type];
  return {
    ...s,
    type,
    listeners: s.listeners.map((l) => (PROTOCOLS[type].includes(l.protocol) ? l : { ...l, protocol, certificateId: '' })),
    check: type === 'network' && s.check === 'HTTP' ? 'TCP' : s.check,
  };
}

const subnetLabel = (c: Catalog) => (x: { id: string; name: string }) => {
  const s = c.subnets.get(x.id);
  return `${x.name || x.id.slice(0, 8)}${s?.cidr ? ` ${s.cidr}` : ''}${s?.network ? ` — ${s.network}` : ''}`;
};

/** The fields of a load balancer. `existing`: its type and subnet cannot change any more. */
export function BalancerFields({
  value: s,
  onChange,
  errors,
  catalog,
  existing,
  lbHealthCheck,
}: {
  value: BalancerState;
  onChange: (s: BalancerState) => void;
  errors: BalancerErrors;
  catalog: Catalog;
  existing?: boolean;
  /** the group checks the health in load balancers */
  lbHealthCheck: boolean;
}) {
  const { t } = useT();
  const set = (x: Partial<BalancerState>) => onChange({ ...s, ...x });
  const d = catalog.data;
  const subnetsAvailable = catalog.isLoading || (!!d && !d.unavailable.includes('subnets'));
  const certificatesAvailable = catalog.isLoading || (!!d && !d.unavailable.includes('certificates'));
  const subnets = [...catalog.subnets.values()];
  // one another service manages may not be put on a listener
  const certificates = [...catalog.certificates.values()].filter((x) => !x.operator || s.listeners.some((l) => l.certificateId === x.id));
  const application = s.type === 'application';
  const port = (id: string, label: string, v: string, onPort: (v: string) => void) => (
    <FlexItem style={{ width: 90 }}>
      <TextInput id={id} aria-label={label} placeholder={label} title={label} value={v} onChange={(_e, x) => onPort(digits(x))} validated={v && !inRange(v, 1, 65535) ? 'error' : 'default'} />
    </FlexItem>
  );
  const number = (id: string, v: string, key: 'interval' | 'timeout' | 'healthy' | 'unhealthy', bad: boolean) => (
    <Narrow>
      <TextInput id={id} value={v} onChange={(_e, x) => set({ [key]: digits(x) })} validated={bad ? 'error' : 'default'} />
    </Narrow>
  );
  return (
    <>
      <FormGroup label={t('balancer.type')} help={existing ? t('balancer.fixedHelp') : undefined} fieldId="balancer-type" role="radiogroup">
        <Radio
          id="balancer-application"
          name="balancer-type"
          label={t('balancer.application')}
          description={t('balancer.applicationHelp')}
          isChecked={application}
          isDisabled={existing || !canApplication(catalog)}
          onChange={() => onChange(ofType(s, 'application'))}
        />
        <Radio id="balancer-network" name="balancer-type" label={t('balancer.network')} description={t('balancer.networkHelp')} isChecked={!application} isDisabled={existing} onChange={() => onChange(ofType(s, 'network'))} />
        {!canApplication(catalog) && !existing && fieldWarning(t('balancer.applicationOff'), 'balancer-application')}
      </FormGroup>
      <FormGroup label={t('balancer.subnet')} help={existing ? t('balancer.fixedHelp') : t('balancer.subnetHelp')} fieldId="balancer-subnet" isRequired>
        {existing ? (
          <span data-testid="balancer-subnet">{subnetLabel(catalog)({ id: s.subnetId, name: catalog.subnets.get(s.subnetId)?.name ?? '' })}</span>
        ) : (
          <EngineSelect
            id="balancer-subnet"
            value={s.subnetId}
            onChange={(v) => set({ subnetId: v })}
            items={subnets}
            available={subnetsAvailable}
            loading={catalog.isLoading}
            empty={t('balancer.chooseSubnet')}
            label={subnetLabel(catalog)}
            invalid={!!s.subnetId && !!errors.subnet}
          />
        )}
        {s.subnetId && errors.subnet && fieldError(errors.subnet, 'balancer-subnet')}
      </FormGroup>
      <FormGroup label={t('balancer.memberSubnet')} help={t('balancer.memberSubnetHelp')} fieldId="balancer-member-subnet">
        <EngineSelect
          id="balancer-member-subnet"
          value={s.memberSubnetId}
          onChange={(v) => set({ memberSubnetId: v })}
          items={subnets}
          available={subnetsAvailable}
          loading={catalog.isLoading}
          empty={t('balancer.sameSubnet')}
          label={subnetLabel(catalog)}
          invalid={!!errors.memberSubnet}
        />
        {errors.memberSubnet && fieldError(errors.memberSubnet, 'balancer-member-subnet')}
      </FormGroup>
      <FormGroup label={t('lb.listeners')} help={t(!application ? 'balancer.listenersNetworkHelp' : canHttps(catalog) ? 'balancer.listenersHelp' : 'balancer.listenersHttpHelp')} fieldId="balancer-listeners" role="group" isRequired>
        <RowsEditor<ListenerRow>
          id="balancer-listener"
          rows={s.listeners}
          onChange={(listeners) => set({ listeners })}
          make={() => ({ protocol: PROTOCOLS[s.type][0], port: '', targetPort: s.listeners[0]?.targetPort ?? '', certificateId: '' })}
          addLabel={t('balancer.listenerAdd')}
          removeLabel={t('balancer.listenerRemove')}
          render={(r, i, update) => (
            <>
              <FlexItem style={{ width: 110 }}>
                <FormSelect id={`balancer-protocol-${i}`} aria-label={t('balancer.protocol')} value={r.protocol} onChange={(_e, v) => update({ protocol: v as Protocol, certificateId: v === 'HTTPS' ? r.certificateId : '' })}>
                  {PROTOCOLS[s.type].map((p) => (
                    <FormSelectOption key={p} value={p} label={p} isDisabled={p === 'HTTPS' && !canHttps(catalog)} />
                  ))}
                </FormSelect>
              </FlexItem>
              {port(`balancer-port-${i}`, t('balancer.port'), r.port, (v) => update({ port: v }))}
              <FlexItem alignSelf={{ default: 'alignSelfCenter' }}>→</FlexItem>
              {port(`balancer-target-${i}`, t('balancer.targetPort'), r.targetPort, (v) => update({ targetPort: v }))}
              <FlexItem flex={{ default: 'flex_1' }}>
                {r.protocol === 'HTTPS' && (
                  <EngineSelect
                    id={`balancer-certificate-${i}`}
                    value={r.certificateId}
                    onChange={(v) => update({ certificateId: v })}
                    items={certificates}
                    available={certificatesAvailable}
                    loading={catalog.isLoading}
                    empty={t(certificates.length ? 'balancer.chooseCertificate' : 'balancer.noCertificates')}
                    label={(x) => certificateLabel(catalog, x.id, t)}
                  />
                )}
              </FlexItem>
            </>
          )}
        />
        {errors.listeners && fieldError(errors.listeners, 'balancer-listeners')}
      </FormGroup>
      {application && (
        <FormGroup label={t('balancer.algorithm')} help={t('balancer.algorithmHelp')} fieldId="balancer-algorithm">
          <Narrow width={260}>
            <FormSelect id="balancer-algorithm" value={s.algorithm} onChange={(_e, v) => set({ algorithm: v as BalancerState['algorithm'] })}>
              <FormSelectOption value="ROUND_ROBIN" label={t('balancer.ROUND_ROBIN')} />
              <FormSelectOption value="LEAST_CONNECTIONS" label={t('balancer.LEAST_CONNECTIONS')} />
            </FormSelect>
          </Narrow>
        </FormGroup>
      )}
      <FormGroup label={t('balancer.check')} help={t('balancer.checkHelp')} fieldId="balancer-check">
        <Narrow width={260}>
          <FormSelect id="balancer-check" value={s.check} onChange={(_e, v) => set({ check: v as CheckKind })}>
            {application && <FormSelectOption value="HTTP" label="HTTP" />}
            <FormSelectOption value="TCP" label="TCP" />
            <FormSelectOption value="none" label={t('balancer.checkNone')} />
          </FormSelect>
        </Narrow>
        {s.check === 'none' && lbHealthCheck && fieldWarning(t('balancer.checkNoneLb'), 'balancer-check')}
      </FormGroup>
      {s.check === 'HTTP' && (
        <>
          <FormGroup label={t('balancer.path')} fieldId="balancer-path" isRequired>
            <TextInput id="balancer-path" value={s.path} onChange={(_e, v) => set({ path: v })} maxLength={2048} validated={errors.path ? 'error' : 'default'} />
            {errors.path && fieldError(errors.path, 'balancer-path')}
          </FormGroup>
          <FormGroup label={t('balancer.codes')} help={t('balancer.codesHelp')} fieldId="balancer-codes" isRequired>
            <Narrow>
              <TextInput id="balancer-codes" value={s.codes} onChange={(_e, v) => set({ codes: v })} validated={errors.codes ? 'error' : 'default'} />
            </Narrow>
            {errors.codes && fieldError(errors.codes, 'balancer-codes')}
          </FormGroup>
        </>
      )}
      {s.check !== 'none' && (
        <>
          <FormGroup label={t('balancer.interval')} fieldId="balancer-interval" isRequired>
            {number('balancer-interval', s.interval, 'interval', !!errors.times)}
          </FormGroup>
          <FormGroup label={t('balancer.timeout')} help={t('balancer.timeoutHelp')} fieldId="balancer-timeout" isRequired>
            {number('balancer-timeout', s.timeout, 'timeout', !!errors.times)}
            {errors.times && fieldError(errors.times, 'balancer-times')}
          </FormGroup>
          <FormGroup label={t('balancer.healthy')} help={t('balancer.healthyHelp')} fieldId="balancer-healthy" isRequired>
            {number('balancer-healthy', s.healthy, 'healthy', !!errors.thresholds)}
          </FormGroup>
          <FormGroup label={t('balancer.unhealthy')} help={t('balancer.unhealthyHelp')} fieldId="balancer-unhealthy" isRequired>
            {number('balancer-unhealthy', s.unhealthy, 'unhealthy', !!errors.thresholds)}
            {errors.thresholds && fieldError(errors.thresholds, 'balancer-thresholds')}
          </FormGroup>
        </>
      )}
      <FormGroup label={t('lb.delayLabel')} help={t('lb.delayHelp')} fieldId="balancer-delay" isRequired>
        <Narrow>
          <TextInput id="balancer-delay" value={s.delay} onChange={(_e, v) => set({ delay: digits(v) })} validated={errors.delay ? 'error' : 'default'} />
        </Narrow>
        {errors.delay && fieldError(errors.delay, 'balancer-delay')}
      </FormGroup>
    </>
  );
}

/** "shop-tls — shop.example.com, www.shop.example.com (until …)" */
function certificateLabel(c: Catalog, id: string, t: T): string {
  const x = c.certificates.get(id);
  if (!x) return id;
  const names = x.hostnames.length ? ` — ${x.hostnames.join(', ')}` : '';
  return `${x.name || id.slice(0, 8)}${names}${x.notAfter ? ` (${t('balancer.certificateUntil', { time: formatDate(x.notAfter) })})` : ''}`;
}

/** The section of the dialog of a new group; later it is changed on the Load balancing tab. */
export function BalancerSection(props: { value: BalancerState; onChange: (s: BalancerState) => void; errors: BalancerErrors; catalog: Catalog; lbHealthCheck: boolean }) {
  const { t } = useT();
  const { value, onChange, catalog } = props;
  return (
    <FormSection title={t('group.tabLoadBalancing')}>
      <FormGroup label={t('lb.loadBalancer')} fieldId="group-balancer" role="radiogroup">
        <Radio id="group-balancer-none" name="group-balancer" label={t('balancer.none')} description={t('balancer.noneHelp')} isChecked={!value.on} onChange={() => onChange({ ...value, on: false })} />
        <Radio id="group-balancer-own" name="group-balancer" label={t('balancer.own')} description={t('balancer.ownHelp')} isChecked={value.on} onChange={() => onChange(switchedOn(value, catalog))} />
      </FormGroup>
      {value.on && <BalancerFields {...props} />}
    </FormSection>
  );
}

/** New load balancer, or a change of the one the group has. */
export function BalancerDialog({ group, catalog, onClose }: { group: Group; catalog: Catalog; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const notify = useNotify();
  const existing = !!group.load_balancer;
  const [s, setS] = useState(() => (existing ? balancerState(group.load_balancer) : switchedOn(balancerState(), catalog)));
  const errors = balancerErrors(s, t);
  const save = useApiMutation(
    async () => (await api.asg.PATCH('/v2/groups/{group_id}', { params: { path: { group_id: group.id } }, body: { load_balancer: balancerSetting(s) } })).data!,
    { invalidate: [keys.groups, keys.loadBalancers, keys.provider], success: () => t(existing ? 'balancer.saved' : 'balancer.creating', { group: group.name }) },
  );
  return (
    <FormModal
      id="balancer"
      title={t(existing ? 'balancer.editTitle' : 'balancer.newTitle', { group: group.name })}
      isOpen
      onClose={onClose}
      onSubmit={async () => {
        for (const w of (await save.mutateAsync(undefined)).warnings ?? []) notify.warning(w);
      }}
      canSubmit={!Object.values(errors).some(Boolean)}
      variant="large"
    >
      <BalancerFields value={s} onChange={setS} errors={errors} catalog={catalog} existing={existing} lbHealthCheck={group.health_check_type === 'lb'} />
    </FormModal>
  );
}

export function RemoveBalancerDialog({ group, balancer, onClose }: { group: Group; balancer: GroupBalancer | undefined; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const name = balancer?.name ?? `asg-${group.name}`;
  const remove = useApiMutation(
    async () => (await api.asg.PATCH('/v2/groups/{group_id}', { params: { path: { group_id: group.id } }, body: { load_balancer: null } })).data!,
    { invalidate: [keys.groups, keys.loadBalancers, keys.provider], success: () => t('balancer.removing', { name }) },
  );
  return (
    <ConfirmRemove
      id="balancer-remove"
      title={t('balancer.removeTitle')}
      isOpen
      onClose={onClose}
      onConfirm={() => remove.mutateAsync(undefined)}
      items={[balancer?.vip_address ? `${name} (${balancer.vip_address})` : name]}
      warning={t('balancer.removeHelp', { delay: duration(group.load_balancer?.deregistration_delay ?? 300, t) })}
    />
  );
}

const STATE_COLOR: Record<GroupBalancer['state'], 'blue' | 'green' | 'red' | 'orange'> = { Creating: 'blue', Active: 'green', Error: 'red', Deleting: 'orange' };

export function BalancerStateLabel({ balancer }: { balancer: GroupBalancer | undefined }) {
  const { t } = useT();
  const state = balancer?.state ?? 'Creating';
  return (
    <span data-balancer-state={state}>
      <Tag color={STATE_COLOR[state]}>{t(`balancer.state.${state}`)}</Tag>
    </span>
  );
}

/** The load balancer of a group as it is set and as it is, with what may be done to it. */
export function BalancerCard({ group, balancers, catalog, actions }: { group: Group; balancers: GroupBalancer[] | undefined; catalog: Catalog; actions: ReactNode }) {
  const { t } = useT();
  const b = group.load_balancer;
  const row = balancers?.find((x) => x.current);
  const former = (balancers ?? []).filter((x) => !x.current);
  const subnet = (id: string) => subnetLabel(catalog)({ id, name: catalog.subnets.get(id)?.name ?? '' });
  const h = b?.health_check;
  return (
    <div data-testid="balancer">
      {b && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <Title headingLevel="h3" size="md" style={{ marginRight: 'auto' }}>
              {t('balancer.title')}
            </Title>
            {actions}
          </div>
          {row?.state === 'Error' && (
            <Alert variant="danger" isInline title={t('balancer.errorTitle')} style={{ marginBottom: 8 }} data-testid="balancer-error">
              {row.state_reason && <NamedText text={row.state_reason} />}
            </Alert>
          )}
          <Fields
            items={[
              [t('common.name'), <Mono key="name">{row?.name ?? `asg-${group.name}`}</Mono>],
              [t('balancer.type'), t(b.type === 'application' ? 'balancer.application' : 'balancer.network')],
              [
                t('common.status'),
                <span key="state" className="asg-state">
                  <BalancerStateLabel balancer={row} /> {row?.state !== 'Error' && row?.state_reason && <Muted>{row.state_reason}</Muted>}
                </span>,
              ],
              [t('lb.address'), row?.vip_address ? <Mono key="vip">{row.vip_address}</Mono> : <Muted key="vip">{t('balancer.noAddress')}</Muted>],
              [t('balancer.subnet'), subnet(b.subnet_id)],
              [t('balancer.memberSubnet'), b.member_subnet_id ? subnet(b.member_subnet_id) : t('balancer.sameSubnet')],
              [
                t('lb.listeners'),
                <div key="listeners" data-testid="balancer-listeners">
                  {b.listeners.map((l) => (
                    <div key={`${l.protocol}-${l.port}`}>
                      {`${l.protocol} ${l.port} → ${l.target_port}`} {l.certificate_id && <Muted>{catalog.certificates.get(l.certificate_id)?.name ?? l.certificate_id.slice(0, 8)}</Muted>}
                    </div>
                  ))}
                </div>,
              ],
              ...(b.type === 'application' ? [[t('balancer.algorithm'), t(`balancer.${b.algorithm ?? 'ROUND_ROBIN'}`)] as [string, ReactNode]] : []),
              [
                t('balancer.check'),
                h
                  ? t('balancer.checkValue', { what: h.type === 'HTTP' ? `HTTP ${h.path ?? '/'} (${h.expected_codes ?? '200'})` : 'TCP', interval: duration(h.interval ?? 10, t) })
                  : t('balancer.checkNone'),
              ],
              [t('lb.delay'), duration(b.deregistration_delay ?? 300, t)],
            ]}
          />
        </>
      )}
      {former.map((x) => (
        <Alert
          key={x.id}
          variant="info"
          isInline
          isPlain
          title={t('balancer.deleting', { name: x.vip_address ? `${x.name} (${x.vip_address})` : (x.name ?? x.id) })}
          style={{ marginTop: 8 }}
          data-testid="balancer-former"
        >
          {x.state_reason && <NamedText text={x.state_reason} />}
        </Alert>
      ))}
    </div>
  );
}
