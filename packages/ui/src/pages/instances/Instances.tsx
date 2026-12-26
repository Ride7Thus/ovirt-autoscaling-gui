import { Button, PageSection } from '@patternfly/react-core';
import { useMemo, useState } from 'react';
import { Route, Routes, useParams } from 'react-router-dom';
import { lifecycleState, type Instance } from '@asg-ui/shared';
import { indexBy, nameOf, useGroups, useInstance, useInstances, useLaunchTemplates, useVms } from '../../app/data';
import { formatTime } from '../../app/format';
import { LifecycleLabel, Mono, Muted, NameLink, Tag, VmStatus } from '../../components/Bits';
import { DetailsPage, Fields } from '../../components/Details';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { instanceColumns, instanceSearchText, InstanceVersion, type InstanceCtx } from './instanceColumns';
import { TerminateDialog } from './TerminateDialog';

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
  const [terminate, setTerminate] = useState<Instance | null>(null);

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
          searchText={(i) => instanceSearchText(i, ctx, t)}
          emptyTitle={t('instance.empty')}
          emptyBody={t('instance.emptyBody')}
          defaultSort={{ key: 'name', dir: 'asc' }}
          actions={(sel) => (
            <Button variant="secondary" isDisabled={!sel || lifecycleState(sel) === 'Terminating'} onClick={() => sel && setTerminate(sel)} data-testid="action-terminate">
              {t('instance.terminate')}
            </Button>
          )}
        />
      </PageSection>
      {terminate && (
        <TerminateDialog
          instance={terminate}
          name={nameOf(terminate, ctx.vms, ctx.groups)}
          group={terminate.autoscaling_group_id ? ctx.groups.get(terminate.autoscaling_group_id) : undefined}
          onClose={() => setTerminate(null)}
        />
      )}
    </>
  );
}

function InstanceDetails() {
  const { t } = useT();
  const { vmId } = useParams();
  const instance = useInstance(vmId);
  const ctx = useInstanceCtx();
  const [terminate, setTerminate] = useState(false);
  const i = instance.data;
  const vm = vmId ? ctx.vms.get(vmId) : undefined;
  const group = i?.autoscaling_group_id ? ctx.groups.get(i.autoscaling_group_id) : undefined;
  const name = i ? nameOf(i, ctx.vms, ctx.groups) : (vmId ?? '');

  const general = i && (
    <Fields
      items={[
        [t('common.name'), name],
        [t('instance.vmId'), <Mono key="vm">{i.instance_id}</Mono>],
        [t('instance.state'), <LifecycleLabel key="st" state={lifecycleState(i)} />],
        [t('instance.group'), group ? <NameLink to={`/groups/${group.id}`}>{group.name}</NameLink> : <Muted>{t('instance.noGroup')}</Muted>],
        [t('instance.removal'), i.termination_requested ? <Tag color="orange">{t(i.termination_requested === 'drain' ? 'instance.removalDrain' : 'instance.removalNow')}</Tag> : <Muted>—</Muted>],
        [t('instance.vmStatus'), <VmStatus key="vs" vm={vm} />],
        [t('instance.cluster'), vm?.cluster ?? <Muted>—</Muted>],
        [t('instance.host'), vm?.host ?? <Muted>—</Muted>],
        [t('instance.launchVersion'), <InstanceVersion key="lt" instance={i} ctx={ctx} t={t} />],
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
        actions={
          i && (
            <Button variant="secondary" isDisabled={lifecycleState(i) === 'Terminating'} onClick={() => setTerminate(true)} data-testid="action-terminate">
              {t('instance.terminate')}
            </Button>
          )
        }
        tabs={i ? [{ key: 'general', title: t('common.general'), content: general }] : []}
      />
      {i && terminate && <TerminateDialog instance={i} name={name} group={group} onClose={() => setTerminate(false)} />}
    </>
  );
}
