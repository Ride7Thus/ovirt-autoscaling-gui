import { PageSection } from '@patternfly/react-core';
import { useMemo, type ReactNode } from 'react';
import { Route, Routes, useParams } from 'react-router-dom';
import type { Instance } from '@asg-ui/shared';
import { indexBy, nameOf, useGroups, useInstance, useInstances, useLaunchTemplates, useVms } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged } from '../../app/managed';
import { InstanceState, Mono, Muted, NameLink, Tag, TerminationCountdown, UnhealthyLabel, VmStatus } from '../../components/Bits';
import { InstanceAffinity } from '../groups/GroupAffinity';
import { InstanceProfiles } from '../groups/GroupNetworks';
import { InstanceMembersTab } from '../groups/LoadBalancing';
import { suspension } from '../groups/Processes';
import { DetailsPage, Fields } from '../../components/Details';
import { ExternalLink, NamedText, target } from '../../components/External';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { InstanceActionsTab, InstanceToolbar } from './InstanceActions';
import { HostLink, instanceColumns, instanceSearchText, InstanceVersion, type InstanceCtx } from './instanceColumns';

export function InstancesSection() {
  return (
    <Routes>
      <Route index element={<InstancesList />} />
      <Route path=":vmId/:tab?" element={<InstanceDetails />} />
    </Routes>
  );
}

export function useInstanceCtx(): InstanceCtx & { vmsQuery: ReturnType<typeof useVms>; groupsQuery: ReturnType<typeof useGroups> } {
  const vms = useVms();
  const groups = useGroups();
  const launchTemplates = useLaunchTemplates();
  const byGroup = useMemo(() => indexBy(groups.data), [groups.data]);
  const byTemplate = useMemo(() => indexBy(launchTemplates.data), [launchTemplates.data]);
  return { vms: vms.byId, groups: byGroup, launchTemplates: byTemplate, vmsQuery: vms, groupsQuery: groups };
}

function InstancesList() {
  const { t } = useT();
  const instances = useInstances();
  const ctx = useInstanceCtx();

  return (
    <>
      <PageHeader title={t('nav.instances')} crumbs={[{ label: t('nav.instances') }]} />
      <PageSection>
        <ResourceList
          id="instances"
          rows={instances.data}
          rowId={(i) => i.instance_id}
          columns={instanceColumns(ctx, t, ['state', 'name', 'group', 'version', 'vm', 'host', 'removal', 'inService'])}
          isLoading={instances.isLoading}
          error={instances.error}
          onRetry={() => instances.refetch()}
          onRefresh={() => {
            instances.refetch();
            ctx.vmsQuery.refetch();
          }}
          managed={(i) => isManaged(ctx.groups.get(i.autoscaling_group_id ?? ''))}
          searchText={(i) => instanceSearchText(i, ctx, t)}
          emptyTitle={t('instance.empty')}
          emptyBody={t('instance.emptyBody')}
          defaultSort={{ key: 'name', dir: 'asc' }}
          actions={(sel) => <InstanceToolbar instance={sel} ctx={ctx} />}
        />
      </PageSection>
    </>
  );
}

function InstanceDetails() {
  const { t } = useT();
  const { vmId } = useParams();
  const instance = useInstance(vmId);
  const ctx = useInstanceCtx();
  const all = useInstances();
  const i = instance.data;
  const vm = vmId ? ctx.vms.get(vmId) : undefined;
  const group = i?.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id) : undefined;
  const kept = !!suspension(group, 'ReplaceUnhealthy');
  const name = i ? nameOf(i, ctx.vms, ctx.groups) : (vmId ?? '');
  const replacedBy = all.data?.find((x) => x.replacement_of === vmId && x.status !== 'failed');
  const instanceLink = (id: string, x?: Instance) => (
    <NameLink to={`/instances/${id}`} testId={`link-instance-${id}`}>
      {x ? nameOf(x, ctx.vms, ctx.groups) : (ctx.vms.get(id)?.name ?? id)}
    </NameLink>
  );

  const general = i && (
    <Fields
      items={[
        [
          t('common.name'),
          vm ? (
            <ExternalLink key="name" to={target.vm(vm.name)} id={i.instance_id} testId="instance-vm">
              {vm.name}
            </ExternalLink>
          ) : (
            name
          ),
        ],
        [t('instance.vmId'), <Mono key="vm">{i.instance_id}</Mono>],
        [t('instance.state'), <InstanceState key="st" instance={i} kept={kept} />],
        ...(i.placement_reason
          ? [[t('instance.placementReason'), <span key="pr" style={{ overflowWrap: 'anywhere' }} data-testid="instance-placement-reason">{i.placement_reason}</span>] as [string, ReactNode]]
          : []),
        [t('instance.group'), group ? <NameLink to={`/groups/${group.id}`}>{group.name}</NameLink> : <Muted>{t('instance.noGroup')}</Muted>],
        [t('instance.removal'), i.termination_requested ? <Tag color="orange">{t(i.termination_requested === 'drain' ? 'instance.removalDrain' : 'instance.removalNow')}</Tag> : <Muted>—</Muted>],
        [t('instance.terminationTime'), i.termination_time ? <span data-testid="instance-termination-time">{formatTime(i.termination_time)} <TerminationCountdown time={i.termination_time} /></span> : <Muted>—</Muted>],
        [t('instance.protection'), <span key="prot" data-testid="instance-protection">{i.protected_from_scale_in ? t('instance.protected') : t('instance.notProtected')}</span>],
        [
          t('health.status'),
          <span key="health" data-testid="instance-health">
            {i.health_status === 'Unhealthy' ? (
              <span style={{ overflowWrap: 'anywhere' }}>
                <UnhealthyLabel reason={i.health_status_reason} kept={kept} /> <NamedText text={i.health_status_reason ?? ''} />
              </span>
            ) : (
              t('health.Healthy')
            )}
          </span>,
        ],
        ...(i.replacement_of ? [[t('health.replacementOf'), instanceLink(i.replacement_of, all.data?.find((x) => x.instance_id === i.replacement_of))] as [string, ReactNode]] : []),
        ...(replacedBy ? [[t('health.replacedBy'), instanceLink(replacedBy.instance_id, replacedBy)] as [string, ReactNode]] : []),
        ...(i.rebalance_recommended_at
          ? [[t('instance.rebalanceSince'), <span key="rb" data-testid="instance-rebalance-since">{formatTime(i.rebalance_recommended_at)}</span>] as [string, ReactNode]]
          : []),
        [t('instance.vmStatus'), <VmStatus key="vs" vm={vm} />],
        [t('instance.cluster'), vm?.cluster ? <ExternalLink key="cl" to={target.cluster(vm.cluster)}>{vm.cluster}</ExternalLink> : <Muted>—</Muted>],
        [t('instance.host'), <HostLink key="host" name={vm?.host} />],
        [t('instance.launchVersion'), <InstanceVersion key="lt" instance={i} ctx={ctx} t={t} />],
        ...(i.vnic_profile_ids && Object.keys(i.vnic_profile_ids).length
          ? [[t('instance.vnicProfiles'), <InstanceProfiles key="vp" groupId={i.autoscaling_group_id} profileIds={i.vnic_profile_ids} />] as [string, ReactNode]]
          : []),
        ...(i.affinity_group_ids?.length
          ? [[t('instance.affinityGroups'), <InstanceAffinity key="ag" groupId={i.autoscaling_group_id} ids={i.affinity_group_ids} />] as [string, ReactNode]]
          : []),
        [t('instance.created'), formatTime(i.created_at)],
        [t('instance.inServiceSince'), i.provisioned_at ? formatTime(i.provisioned_at) : <Muted>—</Muted>],
        [t('instance.statusRaw'), <Mono key="raw">{i.status}</Mono>],
        [t('instance.rowId'), <Mono key="row">{i.id}</Mono>],
      ]}
    />
  );

  return (
    <>
      <DetailsPage
        basePath={`/instances/${vmId}`}
        title={name}
        crumbs={[{ label: t('nav.instances'), to: '/instances' }, { label: name }]}
        isLoading={instance.isLoading}
        error={instance.error && (instance.error as { status?: number }).status !== 404 ? instance.error : undefined}
        notFound={!i}
        operator={group?.operator}
        actions={
          i && (
            <span className="asg-actions">
              <InstanceToolbar instance={i} ctx={ctx} />
            </span>
          )
        }
        tabs={
          i
            ? [
                { key: 'general', title: t('common.general'), content: general },
                { key: 'lifecycle-actions', title: t('instance.tabActions'), content: <InstanceActionsTab instance={i} name={name} managed={isManaged(group)} /> },
                ...(i.autoscaling_group_id ? [{ key: 'load-balancing', title: t('group.tabLoadBalancing'), content: <InstanceMembersTab instance={i} /> }] : []),
              ]
            : []
        }
      />
    </>
  );
}
