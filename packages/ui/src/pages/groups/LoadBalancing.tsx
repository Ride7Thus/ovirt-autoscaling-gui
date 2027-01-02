// Load balancing of a group, like AWS AttachLoadBalancerTargetGroups: pools of
// load balancers of ovirt-provider-ovn (Octavia API) the service registers the
// instances of the group in. Every instance in service is a member of every
// attached pool; a leaving one takes no new connections for the deregistration
// delay first. The names of load balancers, listeners, pools and subnets come
// from the provider through the BFF (/api/provider/catalog); without it the
// tab shows ids and the attach dialog takes them. The load balancer the service
// makes for the group is above them (GroupBalancer.tsx); its pools are in the
// list too, but follow its settings.
import { Alert, AlertActionCloseButton, Button, FormSelect, FormSelectOption, Stack, StackItem, TextInput, Title } from '@patternfly/react-core';
import { useState } from 'react';
import { errorMessage, type Group, type Instance, type LoadBalancerAttachment, type LoadBalancerMember, type ProviderCatalog, type ProviderPool } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useGroupBalancers, useInstanceMembers, useLbMembers, useLoadBalancers, useProviderCatalog } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Mono, Muted, NameLink, Tag } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { ExternalLink, NamedText, target } from '../../components/External';
import { FormGroup } from '../../components/Help';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { useInstanceCtx } from '../instances/Instances';
import { BalancerCard, BalancerDialog, RemoveBalancerDialog } from './GroupBalancer';
import { duration } from './Hooks';
import { digits, fieldError, fieldWarning, isInt, Narrow, UUID_RE } from './fields';

type Catalog = ReturnType<typeof useProviderCatalog>;

const OPERATING_COLOR: Record<string, 'green' | 'red' | 'grey' | 'orange'> = { ONLINE: 'green', ERROR: 'red', DEGRADED: 'orange', NO_MONITOR: 'grey', OFFLINE: 'grey' };

/** Operating status of a member (of the health monitor of its pool) or a load balancer. */
export function OperatingStatus({ status }: { status: string | null | undefined }) {
  const { t } = useT();
  if (!status) return <Muted>—</Muted>;
  const key = `lb.operating.${status}` as MessageKey;
  const text = t(key) === key ? status : t(key);
  return (
    <span data-operating={status}>
      <Tag color={OPERATING_COLOR[status] ?? 'grey'}>{text}</Tag>
    </span>
  );
}

/** InService, or Draining until the end of the deregistration delay. */
export function MemberState({ member }: { member: LoadBalancerMember }) {
  const { t } = useT();
  if (member.state === 'InService') return <Tag color="green">{t('lb.memberInService')}</Tag>;
  return (
    <span className="asg-state">
      <Tag color="orange">{t('lb.memberDraining')}</Tag>
      {member.drain_until && <Muted>{t('lb.drainUntil', { time: formatTime(member.drain_until) })}</Muted>}
    </span>
  );
}

const named = (x: { id: string; name: string } | undefined, id: string | null | undefined) => (x?.name ? x.name : id ? id.slice(0, 8) : '—');

/** "api-pool (api-lb)" of a pool id: the names the provider gives, else the start of the ids. */
export function poolLabel(c: Catalog, poolId: string, loadBalancerId?: string | null): string {
  const pool = c.pools.get(poolId);
  const lb = c.loadBalancers.get(loadBalancerId ?? pool?.loadBalancerId ?? '');
  return `${named(pool, poolId)} (${named(lb, loadBalancerId ?? pool?.loadBalancerId)})`;
}

/** An application load balancer (envoy) has no page in the UI of ovirt-provider-ovn. */
const inOvn = (c: Catalog, loadBalancerId: string) => c.loadBalancers.get(loadBalancerId)?.provider !== 'envoy';

/** A pool as a link to its members in the UI of the provider; unknown to the provider: the id. */
function PoolLink({ c, id }: { c: Catalog; id: string }) {
  const pool = c.pools.get(id);
  if (!pool) return <Mono>{id}</Mono>;
  if (!pool.loadBalancerId || !inOvn(c, pool.loadBalancerId)) return <span title={id}>{named(pool, id)}</span>;
  return (
    <ExternalLink to={target.pool(pool.loadBalancerId)} id={id}>
      {named(pool, id)}
    </ExternalLink>
  );
}

function LoadBalancerLink({ c, id }: { c: Catalog; id: string | null | undefined }) {
  const lb = c.loadBalancers.get(id ?? '');
  if (!lb) return <Mono>{id ?? '—'}</Mono>;
  if (!inOvn(c, lb.id)) return <span title={lb.id}>{named(lb, lb.id)}</span>;
  return (
    <ExternalLink to={target.loadBalancer(lb.id)} id={lb.id}>
      {named(lb, lb.id)}
    </ExternalLink>
  );
}

const subnetLabel = (s: ProviderCatalog['subnets'][number]) => `${named(s, s.id)}${s.cidr ? ` ${s.cidr}` : ''}`;

function SubnetLink({ c, id }: { c: Catalog; id: string | null | undefined }) {
  if (!id) return <>—</>;
  const s = c.subnets.get(id);
  if (!s) return <Mono title={id}>{id.slice(0, 8)}</Mono>;
  return (
    <>
      <ExternalLink to={target.subnet(id)} id={id}>
        {named(s, id)}
      </ExternalLink>{' '}
      {s.cidr}
    </>
  );
}

/** The listeners that send to a pool: "web-http TCP:80". */
function listenersOf(c: Catalog, pool: ProviderPool | undefined): string {
  if (!pool) return '';
  return pool.listenerIds
    .map((id) => c.listeners.get(id))
    .filter((l) => !!l)
    .map((l) => `${l!.name || l!.id.slice(0, 8)} ${l!.protocol ?? ''}:${l!.port ?? ''}`)
    .join(', ');
}

function MemberCounts({ a, t }: { a: LoadBalancerAttachment; t: T }) {
  const serving = a.members?.InService ?? 0;
  const draining = a.members?.Draining ?? 0;
  if (!serving && !draining) return <Muted>{t('lb.noMembers')}</Muted>;
  return (
    <span className="asg-state" data-testid={`members-${a.id}`}>
      {serving > 0 && <Tag color="green">{t('lb.countInService', { n: serving })}</Tag>}
      {draining > 0 && <Tag color="orange">{t('lb.countDraining', { n: draining })}</Tag>}
    </span>
  );
}

/** Where the provider could not be asked: the tab shows ids, the dialog takes them. */
function CatalogNotice({ catalog }: { catalog: Catalog }) {
  const { t } = useT();
  if (!catalog.error) {
    return catalog.data?.unavailable.length ? <Alert variant="info" isInline isPlain title={t('lb.subnetsUnavailable')} data-testid="lb-catalog-partial" /> : null;
  }
  const status = (catalog.error as { status?: number }).status;
  return (
    <Alert variant="warning" isInline title={status === 503 ? t('lb.providerOff') : t('lb.providerError')} data-testid="lb-catalog-error">
      {status === 503 ? t('lb.providerOffHelp') : errorMessage(catalog.error)}
    </Alert>
  );
}

export function LoadBalancingTab({ group }: { group: Group }) {
  const { t } = useT();
  const api = useApi();
  const attachments = useLoadBalancers(group.id);
  const balancers = useGroupBalancers(group.id);
  const managed = isManaged(group);
  const off = group.marked_for_deletion || managed;
  const catalog = useProviderCatalog();
  const [selected, setSelected] = useState<LoadBalancerAttachment | undefined>();
  const [dialog, setDialog] = useState<{ kind: 'attach' | 'balancer' | 'balancer-remove' } | { kind: 'edit' | 'detach'; a: LoadBalancerAttachment } | null>(null);
  const [warnings, setWarnings] = useState<{ pool: string; items: string[] } | null>(null);
  const label = (a: LoadBalancerAttachment) => poolLabel(catalog, a.pool_id, a.loadbalancer_id);
  const shown = selected ? attachments.data?.find((a) => a.id === selected.id) : attachments.data?.length === 1 ? attachments.data[0] : undefined;

  const detach = useApiMutation(
    async (a: LoadBalancerAttachment) => (await api.asg.DELETE('/v2/load-balancer-attachments/{attachment_id}', { params: { path: { attachment_id: a.id } } })).data!,
    { invalidate: [keys.loadBalancers], success: (a) => t('lb.detached', { pool: label(a) }) },
  );

  const columns: Column<LoadBalancerAttachment>[] = [
    {
      key: 'lb',
      title: t('lb.loadBalancer'),
      render: (a) => {
        const lb = catalog.loadBalancers.get(a.loadbalancer_id ?? '');
        return (
          <span className="asg-state">
            <LoadBalancerLink c={catalog} id={a.loadbalancer_id} />
            {lb && (
              <>
                <Muted>{lb.vipAddress}</Muted> <OperatingStatus status={lb.operatingStatus} />
              </>
            )}
          </span>
        );
      },
      sort: (a) => catalog.loadBalancers.get(a.loadbalancer_id ?? '')?.name ?? a.loadbalancer_id,
    },
    {
      key: 'pool',
      title: t('lb.pool'),
      render: (a) => {
        const pool = catalog.pools.get(a.pool_id);
        return (
          <span className="asg-state">
            <PoolLink c={catalog} id={a.pool_id} />
            {pool && (pool.healthMonitorId ? <Tag color="cyan">{t('lb.monitor')}</Tag> : <Tag>{t('lb.noMonitor')}</Tag>)}
          </span>
        );
      },
      sort: (a) => catalog.pools.get(a.pool_id)?.name ?? a.pool_id,
    },
    { key: 'listeners', title: t('lb.listeners'), render: (a) => listenersOf(catalog, catalog.pools.get(a.pool_id)) || <Muted>—</Muted> },
    { key: 'port', title: t('lb.memberPort'), render: (a) => a.protocol_port, sort: (a) => a.protocol_port, nowrap: true },
    { key: 'subnet', title: t('lb.subnet'), render: (a) => <SubnetLink c={catalog} id={a.subnet_id} />, nowrap: true },
    { key: 'delay', title: t('lb.delay'), render: (a) => duration(a.deregistration_delay, t), sort: (a) => a.deregistration_delay, nowrap: true },
    { key: 'members', title: t('lb.members'), render: (a) => <MemberCounts a={a} t={t} /> },
    {
      key: 'state',
      title: t('common.status'),
      render: (a) => (
        <span data-attachment-state={a.state}>
          <Tag color={a.state === 'Added' ? 'green' : 'orange'}>{t(a.state === 'Added' ? 'lb.added' : 'lb.removing')}</Tag>
        </span>
      ),
      sort: (a) => a.state,
      nowrap: true,
    },
  ];

  return (
    <Stack hasGutter>
      {(group.load_balancer || !!balancers.data?.length) && (
        <StackItem>
          <BalancerCard
            group={group}
            balancers={balancers.data}
            catalog={catalog}
            actions={
              <>
                <Button variant="secondary" isDisabled={off} onClick={() => setDialog({ kind: 'balancer' })} data-testid="balancer-edit">
                  {t('common.edit')}
                </Button>
                <Button variant="secondary" isDisabled={off} onClick={() => setDialog({ kind: 'balancer-remove' })} data-testid="balancer-remove">
                  {t('common.remove')}
                </Button>
              </>
            }
          />
        </StackItem>
      )}
      {group.health_check_type === 'lb' && attachments.data?.length === 0 && !group.load_balancer && (
        <StackItem>
          <Alert variant="warning" isInline isPlain title={t('lb.lbCheckNoPools')} data-testid="lb-check-no-pools" />
        </StackItem>
      )}
      <StackItem>
        <CatalogNotice catalog={catalog} />
      </StackItem>
      {warnings && (
        <StackItem>
          <Alert
            variant="warning"
            isInline
            title={t('lb.attachedWarnings', { pool: warnings.pool })}
            actionClose={<AlertActionCloseButton onClose={() => setWarnings(null)} />}
            data-testid="lb-warnings"
          >
            <ul>
              {warnings.items.map((w) => (
                <li key={w}>
                  <NamedText text={w} />
                </li>
              ))}
            </ul>
          </Alert>
        </StackItem>
      )}
      <StackItem>
        <ResourceList
          id="load-balancers"
          compact
          rows={attachments.data}
          rowId={(a) => a.id}
          columns={columns}
          isLoading={attachments.isLoading}
          error={attachments.error}
          onRetry={() => attachments.refetch()}
          onRefresh={() => {
            attachments.refetch();
            balancers.refetch();
            catalog.refetch();
          }}
          onSelect={setSelected}
          emptyTitle={t('lb.empty')}
          emptyBody={t('lb.emptyBody')}
          defaultSort={{ key: 'pool', dir: 'asc' }}
          actions={(sel) => (
            <>
              {!group.load_balancer && (
                <Button variant="secondary" isDisabled={off} onClick={() => setDialog({ kind: 'balancer' })} data-testid="balancer-new">
                  {t('balancer.create')}
                </Button>
              )}
              <Button variant="secondary" isDisabled={off} onClick={() => setDialog({ kind: 'attach' })} data-testid="lb-attach">
                {t('lb.attach')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || sel.state === 'Removing' || !!sel.group_balancer_id || managed} onClick={() => sel && setDialog({ kind: 'edit', a: sel })} data-testid="lb-edit">
                {t('common.edit')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || sel.state === 'Removing' || !!sel.group_balancer_id || managed} onClick={() => sel && setDialog({ kind: 'detach', a: sel })} data-testid="lb-detach">
                {t('lb.detach')}
              </Button>
            </>
          )}
        />
      </StackItem>
      {shown && (
        <StackItem>
          <MembersOf attachment={shown} label={label(shown)} />
        </StackItem>
      )}
      {dialog?.kind === 'balancer' && <BalancerDialog group={group} catalog={catalog} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'balancer-remove' && <RemoveBalancerDialog group={group} balancer={balancers.data?.find((x) => x.current)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'attach' && <AttachDialog group={group} catalog={catalog} onClose={() => setDialog(null)} onWarnings={(pool, items) => setWarnings(items.length ? { pool, items } : null)} />}
      {dialog?.kind === 'edit' && <DelayDialog attachment={dialog.a} label={label(dialog.a)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'detach' && (
        <ConfirmRemove
          id="lb-detach"
          title={t('lb.detachTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onConfirm={() => detach.mutateAsync(dialog.a)}
          items={[label(dialog.a)]}
          warning={t('lb.detachHelp', { delay: duration(dialog.a.deregistration_delay, t) })}
          confirmLabel={t('lb.detach')}
        />
      )}
    </Stack>
  );
}

/** The members of the instances of the group in one pool. */
function MembersOf({ attachment, label }: { attachment: LoadBalancerAttachment; label: string }) {
  const { t } = useT();
  const members = useLbMembers(attachment.id);
  const ctx = useInstanceCtx();
  const name = (m: LoadBalancerMember) => {
    const vm = ctx.vms.get(m.instance_id);
    return vm?.name ?? m.instance_id.slice(0, 8);
  };
  const columns: Column<LoadBalancerMember>[] = [
    { key: 'instance', title: t('lb.instance'), render: (m) => <NameLink to={`/instances/${m.instance_id}`}>{name(m)}</NameLink>, sort: name, nowrap: true },
    {
      key: 'address',
      title: t('lb.address'),
      render: (m) => (
        <>
          <Mono title={m.member_id ?? undefined}>{`${m.address}:${m.protocol_port}`}</Mono> {!m.member_id && <Muted>{t('lb.notRegistered')}</Muted>}
        </>
      ),
      sort: (m) => m.address,
      nowrap: true,
    },
    { key: 'state', title: t('lb.memberState'), render: (m) => <MemberState member={m} />, sort: (m) => m.state },
    { key: 'operating', title: t('lb.operatingStatus'), render: (m) => <OperatingStatus status={m.operating_status} />, sort: (m) => m.operating_status, nowrap: true },
  ];
  return (
    <>
      <Title headingLevel="h3" size="md" style={{ marginBottom: 8 }} data-testid="lb-members-title">
        {t('lb.membersOf', { pool: label })}
      </Title>
      <ResourceList
        id="lb-members"
        compact
        rows={members.data}
        rowId={(m) => m.id}
        columns={columns}
        isLoading={members.isLoading}
        error={members.error}
        onRetry={() => members.refetch()}
        onRefresh={() => members.refetch()}
        emptyTitle={t('lb.membersEmpty')}
        emptyBody={t('lb.membersEmptyBody')}
        defaultSort={{ key: 'instance', dir: 'asc' }}
      />
    </>
  );
}

/** The members of one instance in the pools of its group (instance page). */
export function InstanceMembersTab({ instance }: { instance: Instance }) {
  const { t } = useT();
  const q = useInstanceMembers(instance.autoscaling_group_id ?? undefined, instance.instance_id);
  const catalog = useProviderCatalog();
  const byId = new Map((q.attachments.data ?? []).map((a) => [a.id, a]));
  const columns: Column<LoadBalancerMember>[] = [
    {
      key: 'pool',
      title: t('lb.pool'),
      render: (m) => (
        <>
          <PoolLink c={catalog} id={m.pool_id} /> (<LoadBalancerLink c={catalog} id={byId.get(m.attachment_id)?.loadbalancer_id ?? catalog.pools.get(m.pool_id)?.loadBalancerId} />)
        </>
      ),
      sort: (m) => poolLabel(catalog, m.pool_id),
    },
    { key: 'address', title: t('lb.address'), render: (m) => <Mono>{`${m.address}:${m.protocol_port}`}</Mono>, nowrap: true },
    { key: 'state', title: t('lb.memberState'), render: (m) => <MemberState member={m} />, sort: (m) => m.state },
    { key: 'operating', title: t('lb.operatingStatus'), render: (m) => <OperatingStatus status={m.operating_status} />, sort: (m) => m.operating_status, nowrap: true },
    { key: 'since', title: t('lb.registered'), render: (m) => formatTime(m.created_at), sort: (m) => m.created_at, nowrap: true },
  ];
  return (
    <ResourceList
      id="instance-members"
      compact
      rows={q.rows}
      rowId={(m) => m.id}
      columns={columns}
      isLoading={q.isLoading}
      error={q.error}
      onRetry={q.refetch}
      onRefresh={q.refetch}
      emptyTitle={t('lb.instanceEmpty')}
      emptyBody={t('lb.instanceEmptyBody')}
      defaultSort={{ key: 'pool', dir: 'asc' }}
    />
  );
}

/** "web-http TCP:80" of a listener. */
const listenerText = (l: { name: string; id: string; protocol?: string; port?: number }) => `${l.name || l.id.slice(0, 8)} (${l.protocol ?? '?'}:${l.port ?? '?'})`;

function AttachDialog({ group, catalog, onClose, onWarnings }: { group: Group; catalog: Catalog; onClose: () => void; onWarnings: (pool: string, warnings: string[]) => void }) {
  const { t } = useT();
  const api = useApi();
  const byIds = !catalog.data;
  const [lbId, setLbId] = useState('');
  const [listenerId, setListenerId] = useState('');
  const [poolId, setPoolId] = useState('');
  const [port, setPort] = useState('');
  const [subnetId, setSubnetId] = useState('');
  const [delay, setDelay] = useState('300');
  const d = catalog.data;
  // to the pools of a managed one only its service attaches groups (403)
  const loadBalancers = (d?.loadBalancers ?? []).filter((x) => !x.operator);
  const listeners = (d?.listeners ?? []).filter((l) => l.loadBalancerId === lbId);
  const pools = (d?.pools ?? []).filter((p) => p.loadBalancerId === lbId && (!listenerId || p.listenerIds.includes(listenerId)));
  const lb = catalog.loadBalancers.get(lbId);
  const vip = lb?.vipSubnetId ? catalog.subnets.get(lb.vipSubnetId) : undefined;
  // the subnet is typed in when the provider cannot list the subnets
  const subnetById = byIds || !!d?.unavailable.includes('subnets');

  const chooseLb = (id: string) => {
    setLbId(id);
    setListenerId('');
    setPoolId('');
    setPort('');
  };
  const chooseListener = (id: string) => {
    setListenerId(id);
    const l = catalog.listeners.get(id);
    setPoolId(l?.defaultPoolId ?? '');
    if (l?.port) setPort(String(l.port));
  };

  const portN = Number(port);
  const errors = {
    pool: !poolId ? t('lb.choosePool') : byIds && !UUID_RE.test(poolId.trim()) ? t('lb.uuid') : undefined,
    port: !isInt(port) || portN < 1 || portN > 65535 ? t('lb.portRange') : undefined,
    subnet: subnetById && subnetId.trim() && !UUID_RE.test(subnetId.trim()) ? t('lb.uuid') : undefined,
    delay: !isInt(delay) || Number(delay) > 3600 ? t('lb.delayRange') : undefined,
  };
  const attach = useApiMutation(
    async () =>
      (
        await api.asg.POST('/v2/groups/{group_id}/load-balancers', {
          params: { path: { group_id: group.id } },
          body: { pool_id: poolId.trim(), protocol_port: portN, subnet_id: subnetId.trim() || null, deregistration_delay: Number(delay) },
        })
      ).data!,
    { invalidate: [keys.loadBalancers], success: (_a, r) => t('lb.attached', { pool: poolLabel(catalog, r.pool_id, r.loadbalancer_id), group: group.name }) },
  );

  return (
    <FormModal
      id="lb-attach"
      title={t('lb.attachTitle', { group: group.name })}
      isOpen
      onClose={onClose}
      onSubmit={async () => {
        const r = await attach.mutateAsync(undefined);
        onWarnings(poolLabel(catalog, r.pool_id, r.loadbalancer_id), r.warnings ?? []);
      }}
      canSubmit={!Object.values(errors).some(Boolean)}
      submitLabel={t('lb.attach')}
    >
      {byIds ? (
        <>
          <Alert variant="info" isInline isPlain title={t('lb.byIds')} data-testid="lb-by-ids" />
          <FormGroup label={t('lb.poolId')} fieldId="lb-pool-id" isRequired>
            <TextInput id="lb-pool-id" value={poolId} onChange={(_e, v) => setPoolId(v)} validated={poolId && errors.pool ? 'error' : 'default'} />
            {poolId && errors.pool && fieldError(errors.pool, 'pool')}
          </FormGroup>
        </>
      ) : (
        <>
          <FormGroup label={t('lb.loadBalancer')} fieldId="lb-lb" isRequired>
            <FormSelect id="lb-lb" value={lbId} onChange={(_e, v) => chooseLb(v)}>
              <FormSelectOption value="" label={loadBalancers.length ? t('lb.chooseLb') : t('lb.noLbs')} isPlaceholder isDisabled />
              {loadBalancers.map((x) => (
                <FormSelectOption key={x.id} value={x.id} label={`${x.name || x.id.slice(0, 8)}${x.vipAddress ? ` — ${x.vipAddress}` : ''}`} />
              ))}
            </FormSelect>
          </FormGroup>
          <FormGroup label={t('lb.listener')} help={t('lb.listenerHelp')} fieldId="lb-listener">
            <FormSelect id="lb-listener" value={listenerId} onChange={(_e, v) => chooseListener(v)} isDisabled={!lbId}>
              <FormSelectOption value="" label={t('lb.anyListener')} />
              {listeners.map((l) => (
                <FormSelectOption key={l.id} value={l.id} label={listenerText(l)} />
              ))}
            </FormSelect>
          </FormGroup>
          <FormGroup label={t('lb.pool')} fieldId="lb-pool" isRequired>
            <FormSelect id="lb-pool" value={poolId} onChange={(_e, v) => setPoolId(v)} isDisabled={!lbId}>
              <FormSelectOption value="" label={lbId && !pools.length ? t('lb.noPools') : t('lb.choosePool')} isPlaceholder isDisabled />
              {pools.map((p) => (
                <FormSelectOption key={p.id} value={p.id} label={`${p.name || p.id.slice(0, 8)} — ${p.protocol ?? ''} ${p.algorithm ?? ''}, ${t(p.healthMonitorId ? 'lb.monitor' : 'lb.noMonitor')}`} />
              ))}
            </FormSelect>
            {poolId && group.health_check_type === 'lb' && !catalog.pools.get(poolId)?.healthMonitorId && fieldWarning(t('lb.noMonitorLb'), 'monitor')}
          </FormGroup>
        </>
      )}
      <FormGroup label={t('lb.memberPort')} help={t('lb.memberPortHelp')} fieldId="lb-port" isRequired>
        <Narrow>
          <TextInput id="lb-port" value={port} onChange={(_e, v) => setPort(digits(v))} validated={port && errors.port ? 'error' : 'default'} />
        </Narrow>
        {port && errors.port ? fieldError(errors.port, 'port') : null}
      </FormGroup>
      <FormGroup label={t('lb.subnet')} help={t('lb.subnetHelp')} fieldId="lb-subnet">
        {subnetById ? (
          <TextInput id="lb-subnet" value={subnetId} onChange={(_e, v) => setSubnetId(v)} placeholder={t('lb.subnetVip')} validated={errors.subnet ? 'error' : 'default'} />
        ) : (
          <FormSelect id="lb-subnet" value={subnetId} onChange={(_e, v) => setSubnetId(v)}>
            <FormSelectOption value="" label={vip ? t('lb.subnetVipNamed', { subnet: subnetLabel(vip) }) : t('lb.subnetVip')} />
            {(d?.subnets ?? []).map((s) => (
              <FormSelectOption key={s.id} value={s.id} label={`${subnetLabel(s)}${s.network ? ` — ${s.network}` : ''}`} />
            ))}
          </FormSelect>
        )}
        {errors.subnet && fieldError(errors.subnet, 'subnet')}
      </FormGroup>
      <FormGroup label={t('lb.delayLabel')} help={t('lb.delayHelp')} fieldId="lb-delay" isRequired>
        <Narrow>
          <TextInput id="lb-delay" value={delay} onChange={(_e, v) => setDelay(digits(v))} validated={errors.delay ? 'error' : 'default'} />
        </Narrow>
        {errors.delay && fieldError(errors.delay, 'delay')}
      </FormGroup>
    </FormModal>
  );
}

function DelayDialog({ attachment, label, onClose }: { attachment: LoadBalancerAttachment; label: string; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const [delay, setDelay] = useState(String(attachment.deregistration_delay));
  const bad = !isInt(delay) || Number(delay) > 3600;
  const save = useApiMutation(
    async () =>
      (
        await api.asg.PATCH('/v2/load-balancer-attachments/{attachment_id}', {
          params: { path: { attachment_id: attachment.id } },
          body: { deregistration_delay: Number(delay) },
        })
      ).data!,
    { invalidate: [keys.loadBalancers], success: () => t('lb.delaySaved', { pool: label }) },
  );
  return (
    <FormModal id="lb-edit" title={t('lb.editTitle', { pool: label })} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={!bad && Number(delay) !== attachment.deregistration_delay} variant="small">
      <FormGroup label={t('lb.delayLabel')} help={t('lb.delayEditHelp')} fieldId="lb-delay" isRequired>
        <Narrow>
          <TextInput id="lb-delay" value={delay} onChange={(_e, v) => setDelay(digits(v))} validated={bad ? 'error' : 'default'} autoFocus />
        </Narrow>
        {bad && fieldError(t('lb.delayRange'), 'delay')}
      </FormGroup>
    </FormModal>
  );
}
