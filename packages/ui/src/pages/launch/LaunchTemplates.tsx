// Launch templates: what the VMs of a group start with, in versions that are
// never changed (like EC2 launch templates). A group launches a version by
// number, $Default or $Latest. A template used by a group cannot be removed.
import { Button, FormGroup, PageSection, TextInput } from '@patternfly/react-core';
import { useMemo, useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import type { Group, LaunchTemplate, LaunchTemplateUpdate } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useGroups, useLaunchTemplates, useLaunchVersion } from '../../app/data';
import { formatTime } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Muted, NameLink } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { ManagedLabel } from '../../components/Managed';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { fieldError } from '../groups/fields';
import { LaunchTemplateDetails } from './LaunchTemplateDetails';
import { VersionDialog } from './VersionDialog';

export function LaunchTemplatesSection() {
  return (
    <Routes>
      <Route index element={<LaunchTemplatesList />} />
      <Route path=":id/:tab?" element={<LaunchTemplateDetails />} />
    </Routes>
  );
}

/** Groups by the launch template they launch. */
export function useUsedBy() {
  const groups = useGroups();
  const usedBy = useMemo(() => {
    const m = new Map<string, Group[]>();
    for (const g of groups.data ?? []) m.set(g.launch_template_id, [...(m.get(g.launch_template_id) ?? []), g]);
    return m;
  }, [groups.data]);
  return { groups, usedBy };
}

export function GroupLinks({ groups }: { groups: Group[] | undefined }) {
  const { t } = useT();
  if (!groups?.length) return <Muted>{t('lt.unused')}</Muted>;
  return (
    <span className="asg-tags">
      {groups.map((g) => (
        <NameLink key={g.id} to={`/groups/${g.id}`}>
          {g.name}
        </NameLink>
      ))}
    </span>
  );
}

const NAME_RE = /^[A-Za-z0-9_.-]+$/;

/** Name and description of a launch template (versions are made with VersionDialog). */
export function EditLaunchTemplateDialog({ template, onClose }: { template: LaunchTemplate; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const all = useLaunchTemplates();
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description ?? '');
  const nameError = !name.trim()
    ? t('common.required')
    : !NAME_RE.test(name.trim())
      ? t('group.namingChars')
      : all.data?.some((x) => x.name === name.trim() && x.id !== template.id)
        ? t('lt.nameTaken')
        : undefined;
  const save = useApiMutation(
    async () => {
      const body: LaunchTemplateUpdate = {};
      if (name.trim() !== template.name) body.name = name.trim();
      if (description.trim() !== (template.description ?? '')) body.description = description.trim() || null;
      if (!Object.keys(body).length) return template;
      return (await api.asg.PATCH('/v2/launch-templates/{launch_template_id}', { params: { path: { launch_template_id: template.id } }, body })).data!;
    },
    { invalidate: [keys.launchTemplates], success: (_a, lt) => t('common.updated', { kind: t('kind.launchTemplate'), name: lt.name }) },
  );
  return (
    <FormModal id="lt-edit" title={t('lt.editTitle')} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={!nameError}>
      <FormGroup label={t('common.name')} fieldId="lt-name" isRequired>
        <TextInput id="lt-name" value={name} onChange={(_e, v) => setName(v)} validated={nameError ? 'error' : 'default'} autoFocus />
        {nameError && fieldError(nameError, 'name')}
      </FormGroup>
      <FormGroup label={t('common.description')} fieldId="lt-description">
        <TextInput id="lt-description" value={description} onChange={(_e, v) => setDescription(v)} />
      </FormGroup>
    </FormModal>
  );
}

export function RemoveLaunchTemplateDialog({ template, usedBy, onClose, onDone }: { template: LaunchTemplate; usedBy: Group[] | undefined; onClose: () => void; onDone?: () => void }) {
  const { t } = useT();
  const api = useApi();
  const remove = useApiMutation(
    async (lt: LaunchTemplate) => {
      await api.asg.DELETE('/v2/launch-templates/{launch_template_id}', { params: { path: { launch_template_id: lt.id } } });
      onDone?.();
    },
    { invalidate: [keys.launchTemplates], success: (lt) => t('lt.removed', { name: lt.name }) },
  );
  return (
    <ConfirmRemove
      id="remove-lt"
      title={t('lt.removeTitle')}
      isOpen
      onClose={onClose}
      onConfirm={() => remove.mutateAsync(template)}
      items={[template.name]}
      warning={t('lt.removeWarning', { n: template.latest_version })}
      blocked={usedBy?.length ? t('lt.inUse', { groups: usedBy.map((g) => g.name).join(', ') }) : undefined}
    />
  );
}

type DialogState = { kind: 'new' } | { kind: 'edit' | 'remove' | 'version'; template: LaunchTemplate } | null;

function LaunchTemplatesList() {
  const { t } = useT();
  const navigate = useNavigate();
  const templates = useLaunchTemplates();
  const { groups, usedBy } = useUsedBy();
  const [dialog, setDialog] = useState<DialogState>(null);

  const columns: Column<LaunchTemplate>[] = [
    {
      key: 'name',
      title: t('common.name'),
      render: (x) => (
        <>
          <NameLink to={`/launch-templates/${x.id}`} testId={`link-${x.name}`}>
            {x.name}
          </NameLink>
          <ManagedLabel operator={x.operator} />
        </>
      ),
      sort: (x) => x.name,
      nowrap: true,
    },
    { key: 'description', title: t('common.description'), render: (x) => x.description || <Muted>—</Muted>, sort: (x) => x.description },
    { key: 'default', title: t('lt.defaultVersion'), render: (x) => x.default_version, sort: (x) => x.default_version },
    { key: 'latest', title: t('lt.latestVersion'), render: (x) => x.latest_version, sort: (x) => x.latest_version },
    { key: 'used', title: t('lt.usedBy'), render: (x) => <GroupLinks groups={usedBy.get(x.id)} />, sort: (x) => usedBy.get(x.id)?.length ?? 0 },
    { key: 'updated', title: t('common.updatedAt'), render: (x) => formatTime(x.updated_at), sort: (x) => x.updated_at, nowrap: true },
  ];

  return (
    <>
      <PageHeader title={t('nav.launchTemplates')} crumbs={[{ label: t('nav.launchTemplates') }]} />
      <PageSection>
        <ResourceList
          id="launch-templates"
          rows={templates.data}
          rowId={(x) => x.id}
          columns={columns}
          isLoading={templates.isLoading}
          error={templates.error}
          onRetry={() => templates.refetch()}
          onRefresh={() => {
            templates.refetch();
            groups.refetch();
          }}
          managed={isManaged}
          searchText={(x) => `${x.name} ${x.id} ${x.operator?.name ?? ''} ${x.description ?? ''} ${(usedBy.get(x.id) ?? []).map((g) => g.name).join(' ')}`}
          emptyTitle={t('lt.empty')}
          emptyBody={t('lt.emptyBody')}
          defaultSort={{ key: 'name', dir: 'asc' }}
          actions={(sel) => (
            <>
              <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })} data-testid="action-new">
                {t('common.new')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'edit', template: sel })} data-testid="action-edit">
                {t('common.edit')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'version', template: sel })} data-testid="action-new-version">
                {t('lt.newVersion')}
              </Button>
              <Button variant="secondary" isDisabled={!sel || isManaged(sel)} onClick={() => sel && setDialog({ kind: 'remove', template: sel })} data-testid="action-remove">
                {t('common.remove')}
              </Button>
            </>
          )}
        />
      </PageSection>
      {dialog?.kind === 'new' && <VersionDialog onClose={() => setDialog(null)} onCreated={(lt) => navigate(`/launch-templates/${lt.id}`)} />}
      {dialog?.kind === 'edit' && <EditLaunchTemplateDialog template={dialog.template} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'version' && <NewVersionFromDefault template={dialog.template} onClose={() => setDialog(null)} onCreated={() => navigate(`/launch-templates/${dialog.template.id}/versions`)} />}
      {dialog?.kind === 'remove' && <RemoveLaunchTemplateDialog template={dialog.template} usedBy={usedBy.get(dialog.template.id)} onClose={() => setDialog(null)} />}
    </>
  );
}

/** New version based on the default one (loaded first). */
export function NewVersionFromDefault({ template, onClose, onCreated }: { template: LaunchTemplate; onClose: () => void; onCreated?: () => void }) {
  const source = useLaunchVersion(template.id, String(template.default_version));
  if (source.isLoading) return null;
  return <VersionDialog template={template} source={source.data} onClose={onClose} onCreated={onCreated} />;
}
