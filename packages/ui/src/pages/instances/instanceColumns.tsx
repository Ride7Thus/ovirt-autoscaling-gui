// Columns of instance lists (all instances, instances of a group).
import { Tooltip } from '@patternfly/react-core';
import { lifecycleState, type EngineVm, type Group, type Instance, type LaunchTemplate, type LifecycleState } from '@asg-ui/shared';
import { nameOf } from '../../app/data';
import { formatTime, resolveRef } from '../../app/format';
import { InstanceState, Muted, NameLink, Tag, VmStatus } from '../../components/Bits';
import { ExternalLink, OpenVm, target } from '../../components/External';
import { ManagedLabel } from '../../components/Managed';
import type { Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { NetworkMark } from '../groups/GroupNetworks';
import { suspension } from '../groups/Processes';

export interface InstanceCtx {
  vms: Map<string, EngineVm>;
  groups: Map<string, Group>;
  launchTemplates: Map<string, LaunchTemplate>;
  /** vNIC profiles of former networks or NICs (the instances of one group): their VMs are marked */
  formerProfiles?: Set<string>;
}

const STATE_ORDER: Record<LifecycleState, number> = {
  InService: 0,
  Pending: 1,
  'Pending:Wait': 2,
  'InService:TerminationNotice': 3,
  EnteringStandby: 4,
  Standby: 5,
  Detaching: 6,
  Terminating: 7,
  'Terminating:Wait': 8,
  'Terminating:Proceed': 9,
  Failed: 10,
};

export function HostLink({ name }: { name: string | undefined }) {
  return name ? <ExternalLink to={target.host(name)}>{name}</ExternalLink> : <Muted>—</Muted>;
}

/** "replaces web-1a2b3c": the instance is launched to replace an unhealthy one (until it is in service). */
export function ReplacementOf({ instance, ctx }: { instance: Instance; ctx: InstanceCtx }) {
  const { t } = useT();
  if (!instance.replacement_of) return null;
  const name = ctx.vms.get(instance.replacement_of)?.name ?? instance.replacement_of.slice(0, 8);
  return (
    <Tooltip content={t('health.replacementHelp', { name })}>
      <span data-testid="instance-replacement">
        <Tag color="blue">{t('health.replaces', { name })}</Tag>
      </span>
    </Tooltip>
  );
}

/** "to be replaced": an instance refresh or the maximum instance lifetime replaces the instance. */
export function RebalanceMark({ instance }: { instance: Instance }) {
  const { t } = useT();
  if (!instance.rebalance_recommended_at) return null;
  return (
    <Tooltip content={t('instance.rebalanceHelp', { time: formatTime(instance.rebalance_recommended_at) })}>
      <span data-testid="instance-rebalance">
        <Tag color="purple">{t('instance.rebalance')}</Tag>
      </span>
    </Tooltip>
  );
}

/**
 * The launch template version an instance was created with, marked when its
 * group launches another version now.
 */
export function InstanceVersion({ instance, ctx, t }: { instance: Instance; ctx: InstanceCtx; t: T }) {
  const n = instance.launch_template_version;
  if (n == null || !instance.launch_template_id) return <Muted>—</Muted>;
  const lt = ctx.launchTemplates.get(instance.launch_template_id);
  const g = instance.autoscaling_group_id ? ctx.groups.get(instance.autoscaling_group_id) : undefined;
  const current = g && g.launch_template_id === instance.launch_template_id ? resolveRef(lt, g.launch_template_version) : undefined;
  return (
    <span style={{ whiteSpace: 'nowrap' }} data-testid={`instance-version-${n}`}>
      {lt ? <NameLink to={`/launch-templates/${lt.id}/versions`}>{lt.name}</NameLink> : null} {t('lt.versionN', { n })}
      {g && lt && current !== n && (
        <>
          {' '}
          <Tooltip content={t('instance.versionOldHelp', { n: current ?? '?' })}>
            <span>
              <Tag color="gold">{t('instance.versionOld')}</Tag>
            </span>
          </Tooltip>
        </>
      )}
    </span>
  );
}

export function instanceColumns(ctx: InstanceCtx, t: T, which: ('state' | 'name' | 'group' | 'version' | 'vm' | 'host' | 'removal' | 'created' | 'inService')[]): Column<Instance>[] {
  const all: Record<string, Column<Instance>> = {
    state: {
      key: 'state',
      title: t('instance.state'),
      render: (i) => (
        <span className="asg-state">
          <InstanceState instance={i} kept={!!suspension(ctx.groups.get(i.autoscaling_group_id ?? ''), 'ReplaceUnhealthy')} />
          <ReplacementOf instance={i} ctx={ctx} />
          <RebalanceMark instance={i} />
          <NetworkMark profileIds={i.vnic_profile_ids} former={ctx.formerProfiles} />
        </span>
      ),
      sort: (i) => STATE_ORDER[lifecycleState(i)],
      nowrap: true,
    },
    name: {
      key: 'name',
      title: t('common.name'),
      render: (i) => (
        <>
          <NameLink to={`/instances/${i.instance_id}`} testId={`link-${nameOf(i, ctx.vms, ctx.groups)}`}>
            {nameOf(i, ctx.vms, ctx.groups)}
          </NameLink>{' '}
          {ctx.vms.has(i.instance_id) && <OpenVm name={ctx.vms.get(i.instance_id)!.name} />}
        </>
      ),
      sort: (i) => nameOf(i, ctx.vms, ctx.groups),
      nowrap: true,
    },
    group: {
      key: 'group',
      title: t('instance.group'),
      render: (i) => {
        const g = i.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id) : undefined;
        return g ? (
          <>
            <NameLink to={`/groups/${g.id}`}>{g.name}</NameLink>
            <ManagedLabel operator={g.operator} />
          </>
        ) : (
          <Muted>{t('instance.noGroup')}</Muted>
        );
      },
      sort: (i) => (i.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id)?.name : null),
    },
    version: {
      key: 'version',
      title: t('instance.launchVersion'),
      render: (i) => <InstanceVersion instance={i} ctx={ctx} t={t} />,
      sort: (i) => `${ctx.launchTemplates.get(i.launch_template_id ?? '')?.name ?? ''} ${String(i.launch_template_version ?? 0).padStart(9, '0')}`,
    },
    vm: { key: 'vm', title: t('instance.vmStatus'), render: (i) => <VmStatus vm={ctx.vms.get(i.instance_id)} />, sort: (i) => ctx.vms.get(i.instance_id)?.status },
    host: { key: 'host', title: t('instance.host'), render: (i) => <HostLink name={ctx.vms.get(i.instance_id)?.host} />, sort: (i) => ctx.vms.get(i.instance_id)?.host },
    removal: {
      key: 'removal',
      title: t('instance.removal'),
      render: (i) => (i.termination_requested ? <Tag color="orange">{t(i.termination_requested === 'drain' ? 'instance.removalDrain' : 'instance.removalNow')}</Tag> : <Muted>—</Muted>),
    },
    created: { key: 'created', title: t('instance.created'), render: (i) => formatTime(i.created_at), sort: (i) => i.created_at, nowrap: true },
    inService: { key: 'inService', title: t('instance.inServiceSince'), render: (i) => (i.provisioned_at ? formatTime(i.provisioned_at) : <Muted>—</Muted>), sort: (i) => i.provisioned_at, nowrap: true },
  };
  return which.map((k) => all[k]);
}

export function instanceSearchText(i: Instance, ctx: InstanceCtx, t: T): string {
  const g = i.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id) : undefined;
  const vm = ctx.vms.get(i.instance_id);
  const protection = i.protected_from_scale_in ? t('instance.protected') : '';
  const health = i.health_status === 'Unhealthy' ? t('health.Unhealthy') : '';
  const rebalance = i.rebalance_recommended_at ? t('instance.rebalance') : '';
  const waits = i.placement_reason ? t('instance.waitsForHost') : '';
  return `${nameOf(i, ctx.vms, ctx.groups)} ${i.instance_id} ${g?.name ?? ''} ${vm?.host ?? ''} ${t(`lifecycle.${lifecycleState(i)}` as MessageKey)} ${protection} ${health} ${rebalance} ${waits}`;
}
