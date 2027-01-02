// One launch template: General (with its default version), Versions (new
// version from the selected one, set as default, remove), Compare (two
// versions side by side, changed rows marked) and the groups that use it.
import { Button, FormSelect, FormSelectOption, Modal, ModalVariant, Stack, StackItem, Title, Toolbar, ToolbarContent, ToolbarItem } from '@patternfly/react-core';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Group, LaunchTemplate, LaunchTemplateVersion } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useLaunchTemplate, useLaunchVersions } from '../../app/data';
import { DEFAULT_VERSION, formatTime, refLabel, resolveRef, sizeSummary } from '../../app/format';
import { isManaged } from '../../app/managed';
import { Mono, Muted, NameLink, Tag } from '../../components/Bits';
import { DetailsPage, Fields } from '../../components/Details';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { ResourceList, type Column } from '../../components/ResourceList';
import { Loading } from '../../components/States';
import { useT, type T } from '../../i18n';
import { EditLaunchTemplateDialog, GroupLinks, RemoveLaunchTemplateDialog, useUsedBy } from './LaunchTemplates';
import { VersionDialog } from './VersionDialog';
import { TemplateLink, useVersionCtx, VersionDiff, VersionFields } from './versionView';

export function VersionBadges({ template, n }: { template: LaunchTemplate; n: number }) {
  const { t } = useT();
  return (
    <>
      {n === template.default_version && (
        <>
          {' '}
          <Tag color="blue">{t('lt.default')}</Tag>
        </>
      )}
      {n === template.latest_version && (
        <>
          {' '}
          <Tag color="green">{t('lt.latest')}</Tag>
        </>
      )}
    </>
  );
}

/** Why a version cannot be removed, as far as the UI knows (the service also refuses versions instances were created with). */
function removeBlocked(lt: LaunchTemplate, v: LaunchTemplateVersion, groups: Group[], t: T): string | undefined {
  if (v.version_number === lt.default_version) return t('lt.removeDefault');
  if (v.version_number === lt.latest_version) return t('lt.removeLatest');
  const users = groups.filter((g) => g.launch_template_version === String(v.version_number));
  return users.length ? t('lt.removeUsed', { groups: users.map((g) => g.name).join(', ') }) : undefined;
}

type Dialog = { kind: 'edit' | 'remove' } | { kind: 'version'; source?: LaunchTemplateVersion } | { kind: 'view' | 'removeVersion' | 'default'; version: LaunchTemplateVersion } | null;

export function LaunchTemplateDetails() {
  const { t } = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const api = useApi();
  const lt = useLaunchTemplate(id);
  const versions = useLaunchVersions(id);
  const { usedBy } = useUsedBy();
  const ctx = useVersionCtx();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [onlyChanged, setOnlyChanged] = useState(false);

  const x = lt.data;
  const title = x?.name ?? id;
  const groups = (x && usedBy.get(x.id)) ?? [];
  const byNumber = new Map((versions.data ?? []).map((v) => [v.version_number, v]));
  const defaultVersion = x ? byNumber.get(x.default_version) : undefined;

  const setDefault = useApiMutation(
    async (v: LaunchTemplateVersion) =>
      (await api.asg.PATCH('/v2/launch-templates/{launch_template_id}', { params: { path: { launch_template_id: x!.id } }, body: { default_version: v.version_number } })).data!,
    { invalidate: [keys.launchTemplates, keys.groups], success: (v) => t('lt.defaultSet', { n: v.version_number, name: x!.name }) },
  );
  const removeVersion = useApiMutation(
    async (v: LaunchTemplateVersion) => {
      await api.asg.DELETE('/v2/launch-templates/{launch_template_id}/versions/{version}', { params: { path: { launch_template_id: x!.id, version: v.version_number } } });
    },
    { invalidate: [keys.launchTemplates], success: (v) => t('lt.versionRemoved', { n: v.version_number, name: x!.name }) },
  );

  const general = x && (
    <Stack hasGutter>
      <StackItem>
        <Fields
          items={[
            [t('common.name'), x.name],
            [t('common.id'), <Mono key="id">{x.id}</Mono>],
            [t('common.description'), x.description || <Muted>—</Muted>],
            [t('lt.defaultVersion'), x.default_version],
            [t('lt.latestVersion'), x.latest_version],
            [t('lt.usedBy'), <GroupLinks key="g" groups={groups} />],
            [t('common.createdAt'), formatTime(x.created_at)],
            [t('common.updatedAt'), formatTime(x.updated_at)],
          ]}
        />
      </StackItem>
      <StackItem>
        <Title headingLevel="h3" size="md" style={{ marginBottom: 8 }}>
          {t('lt.defaultVersionTitle', { n: x.default_version })}
        </Title>
        {defaultVersion ? <VersionFields version={defaultVersion} ctx={ctx} t={t} /> : <Loading />}
      </StackItem>
    </Stack>
  );

  const columns: Column<LaunchTemplateVersion>[] = x
    ? [
        {
          key: 'version',
          title: t('lt.version'),
          render: (v) => (
            <span data-testid={`version-${v.version_number}`} style={{ whiteSpace: 'nowrap' }}>
              <b>{v.version_number}</b>
              <VersionBadges template={x} n={v.version_number} />
            </span>
          ),
          sort: (v) => v.version_number,
        },
        { key: 'description', title: t('common.description'), render: (v) => v.description || <Muted>—</Muted> },
        {
          key: 'template',
          title: t('lt.template'),
          render: (v) => <TemplateLink templates={ctx.templates} id={v.template_id} />,
          sort: (v) => ctx.templates.get(v.template_id)?.name ?? v.template_id,
        },
        {
          key: 'size',
          title: t('lt.size'),
          render: (v) => sizeSummary(v, ctx.templates.get(v.template_id), v.instance_type_id ? ctx.catalog.get(v.instance_type_id) : undefined, t),
        },
        { key: 'init', title: t('lt.initKind'), render: (v) => (v.init_kind ? t(`lt.init.${v.init_kind}`) : <Muted>{t('lt.init.none')}</Muted>) },
        { key: 'created', title: t('common.createdAt'), render: (v) => formatTime(v.created_at), sort: (v) => v.created_at, nowrap: true },
      ]
    : [];

  const compareWith = (v: LaunchTemplateVersion): number => {
    if (!x) return v.version_number;
    if (v.version_number !== x.default_version) return x.default_version;
    const older = (versions.data ?? []).map((o) => o.version_number).filter((n) => n < v.version_number);
    return older.length ? Math.max(...older) : x.latest_version;
  };

  const versionsTab = x && (
    <ResourceList
      id="versions"
      compact
      rows={versions.data}
      rowId={(v) => String(v.version_number)}
      columns={columns}
      isLoading={versions.isLoading}
      error={versions.error}
      onRetry={() => versions.refetch()}
      onRefresh={() => versions.refetch()}
      searchText={(v) => `${v.version_number} ${v.description ?? ''} ${ctx.templates.get(v.template_id)?.name ?? ''}`}
      emptyTitle={t('lt.noVersions')}
      defaultSort={{ key: 'version', dir: 'desc' }}
      actions={(sel) => (
        <>
          <Button variant="secondary" isDisabled={isManaged(x)} onClick={() => setDialog({ kind: 'version', source: sel ?? defaultVersion })} data-testid="action-new-version">
            {sel ? t('lt.newVersionFromN', { n: sel.version_number }) : t('lt.newVersion')}
          </Button>
          <Button variant="secondary" isDisabled={!sel || sel.version_number === x.default_version || isManaged(x)} onClick={() => sel && setDialog({ kind: 'default', version: sel })} data-testid="action-set-default">
            {t('lt.setDefault')}
          </Button>
          <Button variant="secondary" isDisabled={!sel} onClick={() => sel && setDialog({ kind: 'view', version: sel })} data-testid="action-view">
            {t('lt.view')}
          </Button>
          <Button
            variant="secondary"
            isDisabled={!sel || (versions.data?.length ?? 0) < 2}
            onClick={() => sel && navigate(`/launch-templates/${x.id}/compare?a=${compareWith(sel)}&b=${sel.version_number}`)}
            data-testid="action-compare"
          >
            {t('lt.compare')}
          </Button>
          <Button variant="secondary" isDisabled={!sel || isManaged(x)} onClick={() => sel && setDialog({ kind: 'removeVersion', version: sel })} data-testid="action-remove-version">
            {t('common.remove')}
          </Button>
        </>
      )}
    />
  );

  const numbers = (versions.data ?? []).map((v) => v.version_number);
  const pick = (k: 'a' | 'b', fallback: number | undefined) => {
    const n = Number(search.get(k));
    return byNumber.has(n) ? n : fallback;
  };
  const a = pick('a', x && byNumber.has(x.default_version) ? x.default_version : numbers[numbers.length - 1]);
  const b = pick('b', numbers[0]);
  const choose = (k: 'a' | 'b', v: string) => {
    const next = new URLSearchParams(search);
    next.set(k, v);
    setSearch(next, { replace: true });
  };
  const versionSelect = (k: 'a' | 'b', value: number | undefined) => (
    <FormSelect id={`compare-${k}`} aria-label={t('lt.version')} value={value ?? ''} onChange={(_e, v) => choose(k, v)} style={{ minWidth: 380 }}>
      {(versions.data ?? []).map((v) => (
        <FormSelectOption key={v.version_number} value={v.version_number} label={versionOption(x!, v, t)} />
      ))}
    </FormSelect>
  );
  const compareTab = x && (
    <Stack hasGutter>
      <StackItem>
        <Toolbar className="asg-toolbar" style={{ padding: 0 }}>
          <ToolbarContent>
            <ToolbarItem>{versionSelect('a', a)}</ToolbarItem>
            <ToolbarItem alignSelf="center">↔</ToolbarItem>
            <ToolbarItem>{versionSelect('b', b)}</ToolbarItem>
          </ToolbarContent>
        </Toolbar>
      </StackItem>
      <StackItem>
        {a !== undefined && b !== undefined ? (
          <VersionDiff a={byNumber.get(a)!} b={byNumber.get(b)!} ctx={ctx} t={t} onlyChanged={onlyChanged} onOnlyChanged={setOnlyChanged} />
        ) : versions.isLoading ? (
          <Loading />
        ) : (
          <Muted>{t('lt.noVersions')}</Muted>
        )}
      </StackItem>
    </Stack>
  );

  const groupsTab = x && <TemplateGroups template={x} groups={groups} />;

  return (
    <>
      <DetailsPage
        basePath={`/launch-templates/${id}`}
        title={title}
        crumbs={[{ label: t('nav.launchTemplates'), to: '/launch-templates' }, { label: String(title) }]}
        isLoading={lt.isLoading}
        error={lt.error && (lt.error as { status?: number }).status !== 404 ? lt.error : undefined}
        notFound={!x}
        operator={x?.operator}
        actions={
          <>
            <Button variant="secondary" isDisabled={!x || isManaged(x)} onClick={() => setDialog({ kind: 'edit' })} data-testid="action-edit">
              {t('common.edit')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={!x || !defaultVersion || isManaged(x)} onClick={() => setDialog({ kind: 'version', source: defaultVersion })} data-testid="action-new-version-header">
              {t('lt.newVersion')}
            </Button>{' '}
            <Button variant="secondary" isDisabled={!x || isManaged(x)} onClick={() => setDialog({ kind: 'remove' })} data-testid="action-remove">
              {t('common.remove')}
            </Button>
          </>
        }
        tabs={
          x
            ? [
                { key: 'general', title: t('common.general'), content: general },
                { key: 'versions', title: `${t('lt.tabVersions')} (${versions.data?.length ?? 0})`, content: versionsTab },
                { key: 'compare', title: t('lt.tabCompare'), content: compareTab },
                { key: 'groups', title: `${t('lt.tabGroups')} (${groups.length})`, content: groupsTab },
              ]
            : []
        }
      />
      {x && dialog?.kind === 'edit' && <EditLaunchTemplateDialog template={x} onClose={() => setDialog(null)} />}
      {x && dialog?.kind === 'remove' && <RemoveLaunchTemplateDialog template={x} usedBy={groups} onClose={() => setDialog(null)} onDone={() => navigate('/launch-templates')} />}
      {x && dialog?.kind === 'version' && <VersionDialog template={x} source={dialog.source} onClose={() => setDialog(null)} onCreated={() => navigate(`/launch-templates/${x.id}/versions`)} />}
      {x && dialog?.kind === 'view' && (
        <Modal
          variant={ModalVariant.large}
          title={t('lt.viewTitle', { name: x.name, n: dialog.version.version_number })}
          isOpen
          onClose={() => setDialog(null)}
          data-testid="dialog-version-view"
          actions={[
            <Button key="close" variant="secondary" onClick={() => setDialog(null)} data-testid="dialog-cancel">
              {t('common.close')}
            </Button>,
          ]}
        >
          <VersionFields version={dialog.version} ctx={ctx} t={t} columns={1} />
        </Modal>
      )}
      {x && dialog?.kind === 'default' && (
        <FormModal id="set-default" title={t('lt.setDefaultTitle')} isOpen onClose={() => setDialog(null)} onSubmit={() => setDefault.mutateAsync(dialog.version)} submitLabel={t('lt.setDefault')} variant="small">
          <p data-testid="set-default-text">
            {t('lt.setDefaultText', { version: versionOption(x, dialog.version, t) })}{' '}
            {t('lt.setDefaultGroups', {
              groups: groups.filter((g) => (g.launch_template_version ?? DEFAULT_VERSION) === DEFAULT_VERSION).map((g) => g.name).join(', ') || t('lt.noGroups'),
            })}
          </p>
        </FormModal>
      )}
      {x && dialog?.kind === 'removeVersion' && (
        <ConfirmRemove
          id="remove-version"
          title={t('lt.removeVersionTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onConfirm={() => removeVersion.mutateAsync(dialog.version)}
          items={[versionOption(x, dialog.version, t)]}
          blocked={removeBlocked(x, dialog.version, groups, t)}
        />
      )}
    </>
  );
}

/** "3 — whoami page (latest)" */
function versionOption(x: LaunchTemplate, v: LaunchTemplateVersion, t: T): string {
  const marks = [v.version_number === x.default_version ? t('lt.default') : '', v.version_number === x.latest_version ? t('lt.latest') : ''].filter(Boolean);
  return `${t('lt.versionN', { n: v.version_number })}${v.description ? ` — ${v.description}` : ''}${marks.length ? ` (${marks.join(', ')})` : ''}`;
}

function TemplateGroups({ template, groups }: { template: LaunchTemplate; groups: Group[] }) {
  const { t } = useT();
  const columns: Column<Group>[] = [
    {
      key: 'name',
      title: t('common.name'),
      render: (g) => (
        <NameLink to={`/groups/${g.id}`} testId={`link-${g.name}`}>
          {g.name}
        </NameLink>
      ),
      sort: (g) => g.name,
      nowrap: true,
    },
    { key: 'ref', title: t('group.launchVersion'), render: (g) => refLabel(template, g.launch_template_version, t), sort: (g) => g.launch_template_version },
    { key: 'resolved', title: t('lt.resolves'), render: (g) => resolveRef(template, g.launch_template_version) ?? <Muted>—</Muted>, sort: (g) => resolveRef(template, g.launch_template_version) },
    { key: 'desired', title: t('group.desired'), render: (g) => g.desired_capacity, sort: (g) => g.desired_capacity },
  ];
  return <ResourceList id="lt-groups" compact rows={groups} rowId={(g) => g.id} columns={columns} emptyTitle={t('lt.noGroups')} defaultSort={{ key: 'name', dir: 'asc' }} />;
}
