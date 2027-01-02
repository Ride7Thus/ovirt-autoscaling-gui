import { Alert, Button, PageSection } from '@patternfly/react-core';
import { useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import type { Group } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useGroups } from '../../app/data';
import { profileLabel, refLabel } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Capacity, ModeLabel, Mono, Muted, NameLink, Tag } from '../../components/Bits';
import { ConfirmRemove } from '../../components/Dialogs';
import { ManagedLabel } from '../../components/Managed';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { CapacityDialog } from './CapacityDialog';
import { GroupDetails } from './GroupDetails';
import { GroupDialog } from './GroupDialog';
import { useGroupContext } from './groupCtx';
import { ProcessesDialog, SuspendedLabel } from './Processes';

export function GroupsSection() {
  return (
    <Routes>
      <Route index element={<GroupsList />} />
      <Route path=":id/:tab?" element={<GroupDetails />} />
    </Routes>
  );
}

export function GroupState({ group }: { group: Group }) {
  const { t } = useT();
  return group.marked_for_deletion ? (
    <Tag color="orange">{t('group.deleting')}</Tag>
  ) : (
    <span className="asg-state">
      <Tag color="green">{t('group.active')}</Tag>
      <SuspendedLabel group={group} />
    </span>
  );
}

/** Delete a group: the controller deletes its VMs, then the group. */
export function RemoveGroupDialog({ group, instances, onClose, onDone }: { group: Group; instances: number; onClose: () => void; onDone?: () => void }) {
  const { t } = useT();
  const api = useApi();
  const remove = useApiMutation(
    async (g: Group) => {
      await api.asg.DELETE('/v2/groups/{group_id}', { params: { path: { group_id: g.id } } });
      onDone?.();
    },
    { invalidate: [keys.groups, keys.instances], success: (g) => t('group.removing', { name: g.name }) },
  );
  return (
    <ConfirmRemove
      id="remove-group"
      title={t('group.removeTitle')}
      isOpen
      onClose={onClose}
      onConfirm={() => remove.mutateAsync(group)}
      items={[group.name]}
      blocked={group.marked_for_deletion ? t('group.alreadyDeleting') : undefined}
      warning={t('group.removeWarning', { n: instances })}
    >
      {group.load_balancer && <Alert variant="warning" isInline isPlain title={t('group.removeBalancer', { name: `asg-${group.name}` })} style={{ marginTop: 8 }} data-testid="remove-balancer" />}
    </ConfirmRemove>
  );
}

type DialogState = { kind: 'new' } | { kind: 'edit' | 'capacity' | 'processes' | 'remove'; group: Group } | null;

function GroupsList() {
  const { t } = useT();
  const navigate = useNavigate();
  const groups = useGroups();
  const ctx = useGroupContext();
  const [dialog, setDialog] = useState<DialogState>(null);

  const columns: Column<Group>[] = [
    {
      key: 'name',
      title: t('common.name'),
      render: (g) => (
        <>
          <NameLink to={`/groups/${g.id}`} testId={`link-${g.name}`}>
            {g.name}
          </NameLink>
          <ManagedLabel operator={g.operator} />
        </>
      ),
      sort: (g) => g.name,
      nowrap: true,
    },
    { key: 'state', title: t('common.status'), render: (g) => <GroupState group={g} />, sort: (g) => (g.marked_for_deletion ? 1 : 0) },
    { key: 'mode', title: t('group.mode'), render: (g) => <ModeLabel mode={g.scaling_mode} />, sort: (g) => g.scaling_mode },
    {
      key: 'capacity',
      title: t('group.capacity'),
      render: (g) => <Capacity inService={ctx.counts(g).InService} desired={g.desired_capacity} max={g.max_size} testId={`capacity-${g.name}`} />,
      sort: (g) => g.desired_capacity,
    },
    { key: 'min', title: t('group.min'), render: (g) => g.min_size, sort: (g) => g.min_size },
    { key: 'max', title: t('group.max'), render: (g) => g.max_size, sort: (g) => g.max_size },
    {
      key: 'launch',
      title: t('group.launchTemplate'),
      render: (g) => {
        const lt = ctx.launchTemplateById.get(g.launch_template_id);
        return (
          <span style={{ whiteSpace: 'nowrap' }}>
            {lt ? <NameLink to={`/launch-templates/${lt.id}`}>{lt.name}</NameLink> : <Mono>{g.launch_template_id.slice(0, 8)}…</Mono>}{' '}
            <Muted>{refLabel(lt, g.launch_template_version, t)}</Muted>
          </span>
        );
      },
      sort: (g) => ctx.launchTemplateById.get(g.launch_template_id)?.name ?? g.launch_template_id,
    },
    {
      key: 'profile',
      title: t('group.profile'),
      render: (g) => {
        const p = ctx.profileById.get(g.cluster_configuration_profile_id);
        return p ? profileLabel(p, t) : <Muted>—</Muted>;
      },
    },
  ];

  return (
    <>
      <PageHeader title={t('nav.groups')} crumbs={[{ label: t('nav.groups') }]} />
      <PageSection>
        <ResourceList
          id="groups"
          rows={groups.data}
          rowId={(g) => g.id}
          columns={columns}
          isLoading={groups.isLoading}
          error={groups.error}
          onRetry={() => groups.refetch()}
          onRefresh={() => {
            groups.refetch();
            ctx.instances.refetch();
          }}
          managed={isManaged}
          searchText={(g) => `${g.name} ${g.id} ${g.naming_template} ${g.operator?.name ?? ''} ${Object.entries(g.tags ?? {}).map(([k, v]) => `${k}=${v}`).join(' ')}`}
          emptyTitle={t('group.empty')}
          emptyBody={t('group.emptyBody')}
          defaultSort={{ key: 'name', dir: 'asc' }}
          actions={(sel) => {
            const off = !sel || sel.marked_for_deletion || isManaged(sel);
            return (
              <>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })} data-testid="action-new">
                  {t('common.new')}
                </Button>
                <Button variant="secondary" isDisabled={off} onClick={() => sel && setDialog({ kind: 'edit', group: sel })} data-testid="action-edit">
                  {t('common.edit')}
                </Button>
                <Button variant="secondary" isDisabled={off} onClick={() => sel && setDialog({ kind: 'capacity', group: sel })} data-testid="action-capacity">
                  {t('group.setCapacity')}
                </Button>
                <Button variant="secondary" isDisabled={off} onClick={() => sel && setDialog({ kind: 'processes', group: sel })} data-testid="action-processes">
                  {t('processes.action')}
                </Button>
                <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'remove', group: sel })} data-testid="action-remove">
                  {t('common.remove')}
                </Button>
              </>
            );
          }}
        />
      </PageSection>
      {dialog?.kind === 'new' && <GroupDialog onClose={() => setDialog(null)} onCreated={(g) => navigate(`/groups/${g.id}`)} />}
      {dialog?.kind === 'edit' && <GroupDialog group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'capacity' && <CapacityDialog group={dialog.group} inService={ctx.counts(dialog.group).InService} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'processes' && <ProcessesDialog group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <RemoveGroupDialog group={dialog.group} instances={Object.values(ctx.counts(dialog.group)).reduce((a, b) => a + b, 0)} onClose={() => setDialog(null)} />
      )}
    </>
  );
}
