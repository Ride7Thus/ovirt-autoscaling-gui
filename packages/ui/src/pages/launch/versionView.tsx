// A launch template version as rows of label / value: the same rows make the
// read-only view and the diff of two versions. Engine ids are shown by name
// when the engine API knows them.
import { Button, Switch, Tooltip } from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import { useState, type ReactNode } from 'react';
import type { EngineItem, EngineTemplate, LaunchTemplateVersion } from '@asg-ui/shared';
import { useCatalog, useTemplates } from '../../app/data';
import { formatTime, templateDetails, templateName } from '../../app/format';
import { Mono, Muted, Tag, TagChips } from '../../components/Bits';
import { Fields } from '../../components/Details';
import { ExternalLink, target, type Target } from '../../components/External';
import { useT, type T } from '../../i18n';

export interface VersionCtx {
  templates: Map<string, EngineTemplate>;
  catalog: Map<string, EngineItem>;
}

export function useVersionCtx(): VersionCtx & { templatesQuery: ReturnType<typeof useTemplates>; catalogQuery: ReturnType<typeof useCatalog> } {
  const templates = useTemplates();
  const catalog = useCatalog();
  return { templates: templates.byId, catalog: catalog.byId, templatesQuery: templates, catalogQuery: catalog };
}

export interface VersionRow {
  key: string;
  label: string;
  view: ReactNode;
  /** compared between versions */
  text: string;
}

/** An engine object by name, a link where WebAdmin has a page of it; its id when the engine API does not know it. */
function named(ctx: VersionCtx, id: string, { link, extra }: { link?: (x: EngineItem) => Target; extra?: (x: EngineItem) => string | undefined } = {}): ReactNode {
  const x = ctx.catalog.get(id);
  if (!x) return <Mono key={id}>{id}</Mono>;
  const more = extra?.(x);
  return (
    <span key={id}>
      {link ? (
        <ExternalLink to={link(x)} id={id}>
          {x.name}
        </ExternalLink>
      ) : (
        <span title={id}>{x.name}</span>
      )}
      {more && ` (${more})`}
    </span>
  );
}

/** The VM template of a version, a link to it. */
export function TemplateLink({ templates, id }: { templates: Map<string, EngineTemplate>; id: string }) {
  const tpl = templates.get(id);
  if (!tpl) return <Mono>{id}</Mono>;
  return (
    <ExternalLink to={target.template(tpl.name)} id={id}>
      {templateName(tpl)}
    </ExternalLink>
  );
}

/** The keys are long and seldom looked at: shown when asked for. */
function SshKeys({ keys }: { keys: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const n = keys.split('\n').filter((x) => x.trim()).length;
  return (
    <>
      <Button variant="link" isInline onClick={() => setOpen(!open)} aria-expanded={open} data-testid="ssh-keys-toggle">
        {open ? t('lt.hideKeys') : n === 1 ? t('lt.showKey') : t('lt.showKeys', { n })}
      </Button>
      {open && (
        <pre className="asg-script" data-testid="ssh-keys">
          {keys}
        </pre>
      )}
    </>
  );
}

function list(items: ReactNode[], empty: ReactNode): ReactNode {
  if (!items.length) return empty;
  return (
    <span className="asg-lines">
      {items.map((x, i) => (
        <span key={i}>{x}</span>
      ))}
    </span>
  );
}

const dash = <Muted>—</Muted>;

export function versionRows(v: LaunchTemplateVersion, ctx: VersionCtx, t: T): VersionRow[] {
  const tpl = ctx.templates.get(v.template_id);
  const init = v.initialization;
  const p = v.placement;
  const asTemplate = (what?: string) => <Muted>{what ? `${t('lt.asTemplate')} (${what})` : t('lt.asTemplate')}</Muted>;
  const gibOf = (mib?: number) => (mib ? t('common.gib', { n: +(mib / 1024).toFixed(1) }) : undefined);
  const it = v.instance_type_id ? ctx.catalog.get(v.instance_type_id) : undefined;
  const byType = <Muted>{t('lt.byInstanceType')}</Muted>;
  const text = (x: unknown) => JSON.stringify(x ?? null);
  const initText = (k: keyof NonNullable<typeof init>) => text(init?.[k]);
  const rows: VersionRow[] = [
    { key: 'description', label: t('common.description'), view: v.description || dash, text: text(v.description) },
    { key: 'template', label: t('lt.template'), view: <><TemplateLink templates={ctx.templates} id={v.template_id} />{tpl && ` — ${templateDetails(tpl, t)}`}</>, text: v.template_id },
    { key: 'cluster', label: t('lt.cluster'), view: v.cluster_id ? named(ctx, v.cluster_id, { link: (x) => target.cluster(x.name) }) : asTemplate(tpl?.cluster), text: text(v.cluster_id) },
    { key: 'cpu', label: t('lt.cpu'), view: v.cpu ? t('common.vcpus', { n: v.cpu }) : it || v.instance_type_id ? byType : asTemplate(tpl?.cpus ? t('common.vcpus', { n: tpl.cpus }) : undefined), text: text(v.cpu) },
    { key: 'memory', label: t('lt.memory'), view: v.memory_gb ? t('common.gib', { n: v.memory_gb }) : it || v.instance_type_id ? byType : asTemplate(gibOf(tpl?.memoryMiB)), text: text(v.memory_gb) },
    {
      key: 'instanceType',
      label: t('lt.instanceType'),
      view: v.instance_type_id ? named(ctx, v.instance_type_id, { extra: (x) => [x.cpus ? t('common.vcpus', { n: x.cpus }) : '', gibOf(x.memoryMiB) ?? ''].filter(Boolean).join(' · ') }) : dash,
      text: text(v.instance_type_id),
    },
    { key: 'cpuProfile', label: t('lt.cpuProfile'), view: v.cpu_profile_id ? named(ctx, v.cpu_profile_id) : <Muted>{t('lt.clusterDefault')}</Muted>, text: text(v.cpu_profile_id) },
    { key: 'disk', label: t('lt.disk'), view: v.disk_size_gb ? t('common.gib', { n: v.disk_size_gb }) : asTemplate(), text: text(v.disk_size_gb) },
    {
      key: 'nics',
      label: t('lt.vnics'),
      view: list(
        (v.vnic_profiles ?? []).map((a) => (
          <>
            <Mono>{a.nic}</Mono> → {named(ctx, a.vnic_profile_id, { link: target.vnicProfile, extra: (x) => x.network })}
          </>
        )),
        asTemplate(),
      ),
      text: text(v.vnic_profiles),
    },
    { key: 'affinity', label: t('lt.migration'), view: p?.affinity ? t(`lt.affinity.${p.affinity}`) : asTemplate(), text: text(p?.affinity) },
    { key: 'hosts', label: t('lt.hosts'), view: list((p?.host_ids ?? []).map((id) => named(ctx, id, { link: (x) => target.host(x.name) })), dash), text: text(p?.host_ids ?? []) },
    { key: 'affinityGroups', label: t('lt.affinityGroups'), view: list((p?.affinity_group_ids ?? []).map((id) => named(ctx, id)), dash), text: text(p?.affinity_group_ids ?? []) },
    { key: 'affinityLabels', label: t('lt.affinityLabels'), view: list((p?.affinity_label_ids ?? []).map((id) => named(ctx, id)), dash), text: text(p?.affinity_label_ids ?? []) },
    {
      key: 'customProperties',
      label: t('lt.customProperties'),
      view: list(
        (v.custom_properties ?? []).map((c) => <Mono key={c.name}>{`${c.name}=${c.value}`}</Mono>),
        dash,
      ),
      text: text(v.custom_properties),
    },
    { key: 'initKind', label: t('lt.initKind'), view: v.init_kind ? <Tag color="purple">{t(`lt.init.${v.init_kind}`)}</Tag> : <Muted>{t('lt.init.none')}</Muted>, text: text(v.init_kind) },
    {
      key: 'script',
      label: t('lt.customScript'),
      view: init?.custom_script ? <pre className="asg-script">{init.custom_script}</pre> : init ? <Muted>{t('lt.templateScript')}</Muted> : <Muted>{t('lt.templateInit')}</Muted>,
      text: initText('custom_script'),
    },
    { key: 'userName', label: t('lt.userName'), view: init?.user_name || dash, text: initText('user_name') },
    { key: 'sshKeys', label: t('lt.sshKeys'), view: init?.authorized_ssh_keys ? <SshKeys keys={init.authorized_ssh_keys} /> : dash, text: initText('authorized_ssh_keys') },
    { key: 'dnsServers', label: t('lt.dnsServers'), view: init?.dns_servers || dash, text: initText('dns_servers') },
    { key: 'dnsSearch', label: t('lt.dnsSearch'), view: init?.dns_search || dash, text: initText('dns_search') },
    { key: 'timezone', label: t('lt.timezone'), view: init?.timezone || dash, text: initText('timezone') },
    {
      key: 'regenerate',
      label: t('lt.regenerateSshKeys'),
      view: init ? (init.regenerate_ssh_keys === false ? t('common.no') : t('common.yes')) : dash,
      text: initText('regenerate_ssh_keys'),
    },
    {
      key: 'nicConfigurations',
      label: t('lt.nicConfigurations'),
      view: list(
        (init?.nic_configurations ?? []).map((n) => (
          <>
            <Mono>{n.name}</Mono> {n.boot_protocol === 'static' ? `static ${n.address}/${n.netmask}${n.gateway ? ` via ${n.gateway}` : ''}` : (n.boot_protocol ?? 'dhcp')}
          </>
        )),
        dash,
      ),
      text: initText('nic_configurations'),
    },
    {
      key: 'lifecycleHelper',
      label: t('lt.lifecycleHelper'),
      view: v.lifecycle_helper === false ? t('common.no') : v.init_kind === 'sysprep' || v.init_kind === 'ignition' ? <Muted>{t('lt.lifecycleHelperNotUsed')}</Muted> : t('common.yes'),
      text: text(v.lifecycle_helper ?? true),
    },
    { key: 'tags', label: t('lt.tags'), view: <TagChips tags={v.tags} />, text: text(v.tags) },
    { key: 'created', label: t('common.createdAt'), view: formatTime(v.created_at), text: v.created_at },
  ];
  return rows;
}

/** A version read-only, in label / value columns. */
export function VersionFields({ version, ctx, t, columns = 2 }: { version: LaunchTemplateVersion; ctx: VersionCtx; t: T; columns?: 1 | 2 }) {
  return <Fields columns={columns} items={versionRows(version, ctx, t).map((r) => [r.label, r.view])} />;
}

/** Two versions side by side; rows that differ are marked. */
export function VersionDiff({
  a,
  b,
  ctx,
  t,
  onlyChanged,
  onOnlyChanged,
}: {
  a: LaunchTemplateVersion;
  b: LaunchTemplateVersion;
  ctx: VersionCtx;
  t: T;
  onlyChanged: boolean;
  onOnlyChanged: (v: boolean) => void;
}) {
  const ra = versionRows(a, ctx, t).filter((r) => r.key !== 'created');
  const rb = new Map(versionRows(b, ctx, t).map((r) => [r.key, r]));
  const changed = ra.filter((r) => r.text !== rb.get(r.key)!.text).length;
  return (
    <div data-testid="version-diff">
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 8 }}>
        <span data-testid="diff-count">{changed ? t('lt.diffCount', { n: changed }) : t('lt.diffNone')}</span>
        <Switch id="compare-only" label={t('lt.onlyChanged')} isChecked={onlyChanged} onChange={(_e, v) => onOnlyChanged(v)} />
      </div>
      <Table variant="compact" className="asg-table asg-diff" aria-label="diff">
        <Thead>
          <Tr>
            <Th width={20}>{t('lt.field')}</Th>
            <Th width={40}>{t('lt.versionN', { n: a.version_number })}</Th>
            <Th width={40}>{t('lt.versionN', { n: b.version_number })}</Th>
          </Tr>
        </Thead>
        <Tbody>
          {ra.map((r) => {
            const other = rb.get(r.key)!;
            const diff = r.text !== other.text;
            if (onlyChanged && !diff) return null;
            return (
              <Tr key={r.key} className={diff ? 'asg-diff-changed' : undefined} data-testid={`diff-${r.key}`} data-changed={diff}>
                <Td dataLabel={t('lt.field')}>
                  {diff ? (
                    <Tooltip content={t('lt.changed')}>
                      <b>{r.label}</b>
                    </Tooltip>
                  ) : (
                    r.label
                  )}
                </Td>
                <Td>{r.view}</Td>
                <Td>{other.view}</Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </div>
  );
}
