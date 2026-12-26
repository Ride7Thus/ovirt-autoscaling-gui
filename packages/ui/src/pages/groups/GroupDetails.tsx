import { Alert, Button, Stack, StackItem } from '@patternfly/react-core';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { instanceName, lifecycleState, type Instance } from '@asg-ui/shared';
import { nameOf, useGroup, useGroupInstances, usePolicies } from '../../app/data';
import { formatTime, profileLabel, templateDetails, templateName } from '../../app/format';
import { Capacity, ModeLabel, Mono, Muted, TagChips, YesNo } from '../../components/Bits';
import { DetailsPage, Fields } from '../../components/Details';
import { ResourceList } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { instanceColumns, instanceSearchText } from '../instances/instanceColumns';
import { useInstanceCtx } from '../instances/Instances';
import { TerminateDialog } from '../instances/TerminateDialog';
import { CapacityDialog } from './CapacityDialog';
import { GroupDialog } from './GroupDialog';
import { countByState, useGroupContext } from './groupCtx';
import { GroupState, RemoveGroupDialog } from './Groups';
import { PoliciesTab } from './Policies';

export function GroupDetails() {
  const { t } = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  const group = useGroup(id);
  const instances = useGroupInstances(id);
  const policies = usePolicies(id);
  const gctx = useGroupContext();
  const ictx = useInstanceCtx();
  const [dialog, setDialog] = useState<'edit' | 'capacity' | 'remove' | null>(null);
  const [terminate, setTerminate] = useState<Instance | null>(null);

  const g = group.data;
  const counts = countByState(instances.data);
  const total = instances.data?.length ?? 0;
  const title = g?.name ?? id;
  const tpl = g ? gctx.templates.byId.get(g.template_id) : undefined;
  const profile = g ? gctx.profileById.get(g.cluster_configuration_profile_id) : undefined;

  const general = g && (
    <Stack hasGutter>
      {g.marked_for_deletion && (
        <StackItem>
          <Alert variant="warning" isInline title={t('group.deletingNotice', { n: total })} data-testid="group-deleting" />
        </StackItem>
      )}
      <StackItem>
        <Fields
          items={[
            [t('common.name'), g.name],
            [t('common.id'), <Mono key="id">{g.id}</Mono>],
            [t('common.status'), <GroupState key="st" group={g} />],
            [t('group.mode'), <ModeLabel key="mode" mode={g.scaling_mode} />],
            [t('group.capacity'), <Capacity key="cap" inService={counts.InService} desired={g.desired_capacity} max={g.max_size} testId="group-capacity" />],
            [t('group.sizes'), t('group.sizesValue', { min: g.min_size, desired: g.desired_capacity, max: g.max_size })],
            [t('group.instanceStates'), t('group.instanceStatesValue', { pending: counts.Pending, terminating: counts.Terminating, failed: counts.Failed })],
            [t('group.template'), tpl ? `${templateName(tpl)} — ${templateDetails(tpl, t)}` : <Mono key="tpl">{g.template_id}</Mono>],
            [t('group.profile'), profile ? profileLabel(profile, t) : <Mono key="p">{g.cluster_configuration_profile_id}</Mono>],
            [t('group.naming'), <span key="n">
              <Mono>{g.naming_template}</Mono> <Muted>{t('group.namingExample', { example: instanceName(g.naming_template, '000000-3f9a2c') })}</Muted>
            </span>],
            [t('group.vmCpu'), g.vm_cpu ?? <Muted>{t('group.fromTemplate')}</Muted>],
            [t('group.vmRam'), g.vm_ram != null ? t('common.gib', { n: g.vm_ram }) : <Muted>{t('group.fromTemplate')}</Muted>],
            [t('group.kubernetes'), <YesNo key="k8s" value={g.kubernetes_node} />],
            [t('group.softScaleDown'), <YesNo key="soft" value={g.soft_scale_down_enabled} />],
            [t('group.tags'), <TagChips key="tags" tags={g.tags} />],
            [t('common.createdAt'), formatTime(g.created_at)],
            [t('common.updatedAt'), formatTime(g.updated_at)],
          ]}
        />
      </StackItem>
    </Stack>
  );

  const instancesTab = (
    <ResourceList
      id="group-instances"
      compact
      rows={instances.data}
      rowId={(i) => i.instance_id}
      columns={instanceColumns(ictx, t, ['state', 'name', 'vm', 'host', 'removal', 'created', 'inService'])}
      isLoading={instances.isLoading}
      error={instances.error}
      onRetry={() => instances.refetch()}
      onRefresh={() => {
        instances.refetch();
        ictx.vmsQuery.refetch();
      }}
      searchText={(i) => instanceSearchText(i, ictx, t)}
      emptyTitle={t('instance.emptyGroup')}
      defaultSort={{ key: 'name', dir: 'asc' }}
      actions={(sel) => (
        <Button variant="secondary" isDisabled={!sel || lifecycleState(sel) === 'Terminating'} onClick={() => sel && setTerminate(sel)} data-testid="action-terminate">
          {t('instance.terminate')}
        </Button>
      )}
    />
  );

  const off = !g || g.marked_for_deletion;
  return (
    <>
      <DetailsPage
        basePath={`/groups/${id}`}
        title={title}
        crumbs={[{ label: t('nav.groups'), to: '/groups' }, { label: String(title) }]}
        isLoading={group.isLoading}
        error={group.error && (group.error as { status?: number }).status !== 404 ? group.error : undefined}
        notFound={!g}
        actions={
          <>
            <Button variant="secondary" isDisabled={off} onClick={() => setDialog('edit')} data-testid="action-edit">
              {t('common.edit')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={off} onClick={() => setDialog('capacity')} data-testid="action-capacity">
              {t('group.setCapacity')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={!g} onClick={() => setDialog('remove')} data-testid="action-remove">
              {t('common.remove')}
            </Button>
          </>
        }
        tabs={
          g
            ? [
                { key: 'general', title: t('common.general'), content: general },
                { key: 'instances', title: `${t('group.tabInstances')} (${total})`, content: instancesTab },
                { key: 'policies', title: `${t('group.tabPolicies')} (${policies.data?.length ?? 0})`, content: <PoliciesTab group={g} /> },
              ]
            : []
        }
      />
      {g && dialog === 'edit' && <GroupDialog group={g} onClose={() => setDialog(null)} />}
      {g && dialog === 'capacity' && <CapacityDialog group={g} inService={counts.InService} onClose={() => setDialog(null)} />}
      {g && dialog === 'remove' && <RemoveGroupDialog group={g} instances={total} onClose={() => setDialog(null)} onDone={() => navigate('/groups')} />}
      {terminate && <TerminateDialog instance={terminate} name={nameOf(terminate, ictx.vms, ictx.groups)} group={g} onClose={() => setTerminate(null)} />}
    </>
  );
}
