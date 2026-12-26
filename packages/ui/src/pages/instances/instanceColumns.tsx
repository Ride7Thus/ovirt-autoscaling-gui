// Columns of instance lists (all instances, instances of a group).
import { lifecycleState, type EngineVm, type Group, type Instance } from '@asg-ui/shared';
import { nameOf } from '../../app/data';
import { formatTime } from '../../app/format';
import { LifecycleLabel, Muted, NameLink, Tag, VmStatus } from '../../components/Bits';
import type { Column } from '../../components/ResourceList';
import type { T } from '../../i18n';

export interface InstanceCtx {
  vms: Map<string, EngineVm>;
  groups: Map<string, Group>;
}

const STATE_ORDER = { InService: 0, Pending: 1, Terminating: 2, Failed: 3 };

export function instanceColumns(ctx: InstanceCtx, t: T, which: ('state' | 'name' | 'group' | 'vm' | 'host' | 'removal' | 'created' | 'inService')[]): Column<Instance>[] {
  const all: Record<string, Column<Instance>> = {
    state: { key: 'state', title: t('instance.state'), render: (i) => <LifecycleLabel state={lifecycleState(i)} />, sort: (i) => STATE_ORDER[lifecycleState(i)], nowrap: true },
    name: {
      key: 'name',
      title: t('common.name'),
      render: (i) => (
        <NameLink to={`/instances/${i.instance_id}`} testId={`link-${nameOf(i, ctx.vms, ctx.groups)}`}>
          {nameOf(i, ctx.vms, ctx.groups)}
        </NameLink>
      ),
      sort: (i) => nameOf(i, ctx.vms, ctx.groups),
      nowrap: true,
    },
    group: {
      key: 'group',
      title: t('instance.group'),
      render: (i) => {
        const g = i.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id) : undefined;
        return g ? <NameLink to={`/groups/${g.id}`}>{g.name}</NameLink> : <Muted>{t('instance.noGroup')}</Muted>;
      },
      sort: (i) => (i.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id)?.name : null),
    },
    vm: { key: 'vm', title: t('instance.vmStatus'), render: (i) => <VmStatus vm={ctx.vms.get(i.instance_id)} />, sort: (i) => ctx.vms.get(i.instance_id)?.status },
    host: { key: 'host', title: t('instance.host'), render: (i) => ctx.vms.get(i.instance_id)?.host ?? <Muted>—</Muted>, sort: (i) => ctx.vms.get(i.instance_id)?.host },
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
  return `${nameOf(i, ctx.vms, ctx.groups)} ${i.instance_id} ${g?.name ?? ''} ${vm?.host ?? ''} ${t(`lifecycle.${lifecycleState(i)}` as const)}`;
}
