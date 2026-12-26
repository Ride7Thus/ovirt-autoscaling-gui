// New launch template / New version of one. A version is never changed: the
// dialog starts from an existing version (the one selected, else the default)
// and creates the next one. Engine objects are chosen from the catalog of the
// BFF (GET /api/engine/catalog); a list the engine does not give takes IDs.
// Hosts, CPU profiles and affinity groups are offered for the cluster the VMs
// start in (the version's, else the template's).
import {
  Checkbox,
  FormGroup,
  FormSection,
  FormSelect,
  FormSelectOption,
  Radio,
  Tab,
  TabTitleIcon,
  TabTitleText,
  Tabs,
  TextArea,
  TextInput,
  FlexItem,
} from '@patternfly/react-core';
import { ExclamationCircleIcon } from '@patternfly/react-icons';
import { useState, type ReactNode } from 'react';
import type { EngineItem, EngineTemplate, Initialization, LaunchTemplate, LaunchTemplateData, LaunchTemplateVersion, NicConfiguration } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useCatalog, useLaunchTemplates, useTemplates, type CatalogKind } from '../../app/data';
import { initKindOf, templateDetails, templateName } from '../../app/format';
import { FormModal } from '../../components/Dialogs';
import { useNotify } from '../../components/Notifications';
import { RowsEditor, rowId } from '../../components/RowsEditor';
import { rowsToTags, tagRows, TagsEditor, type TagRow } from '../../components/TagsEditor';
import { useT, type T } from '../../i18n';
import { digits, fieldError, fieldHelp, isInt, Narrow, UUID_RE } from '../groups/fields';

type Sizing = 'template' | 'custom' | 'instanceType';
type Affinity = '' | 'migratable' | 'user_migratable' | 'pinned';
type BootProtocol = NonNullable<NicConfiguration['boot_protocol']>;

interface NicRow {
  id: number;
  nic: string;
  profileId: string;
}

interface NicConfRow {
  id: number;
  name: string;
  protocol: BootProtocol;
  address: string;
  netmask: string;
  gateway: string;
}

interface PropRow {
  id: number;
  name: string;
  value: string;
}

interface Form {
  name: string;
  ltDescription: string;
  description: string;
  templateId: string;
  clusterId: string;
  sizing: Sizing;
  cpu: string;
  memory: string;
  instanceTypeId: string;
  cpuProfileId: string;
  disk: string;
  nics: NicRow[];
  affinity: Affinity;
  hostIds: string[];
  groupIds: string[];
  labelIds: string[];
  props: PropRow[];
  init: boolean;
  script: string;
  userName: string;
  sshKeys: string;
  dnsServers: string;
  dnsSearch: string;
  timezone: string;
  /** null: as the service defaults (yes) */
  regenerate: boolean | null;
  nicConfs: NicConfRow[];
  tags: TagRow[];
  helper: boolean;
}

const str = (v: string | number | null | undefined) => (v == null ? '' : String(v));

function fromVersion(v?: LaunchTemplateVersion): Form {
  const init = v?.initialization;
  return {
    name: '',
    ltDescription: '',
    description: '',
    templateId: v?.template_id ?? '',
    clusterId: v?.cluster_id ?? '',
    sizing: v?.instance_type_id ? 'instanceType' : v?.cpu != null || v?.memory_gb != null ? 'custom' : 'template',
    cpu: str(v?.cpu),
    memory: str(v?.memory_gb),
    instanceTypeId: v?.instance_type_id ?? '',
    cpuProfileId: v?.cpu_profile_id ?? '',
    disk: str(v?.disk_size_gb),
    nics: (v?.vnic_profiles ?? []).map((a) => ({ id: rowId(), nic: a.nic, profileId: a.vnic_profile_id })),
    affinity: v?.placement?.affinity ?? '',
    hostIds: v?.placement?.host_ids ?? [],
    groupIds: v?.placement?.affinity_group_ids ?? [],
    labelIds: v?.placement?.affinity_label_ids ?? [],
    props: (v?.custom_properties ?? []).map((c) => ({ id: rowId(), name: c.name, value: c.value })),
    init: !!init,
    script: init?.custom_script ?? '',
    userName: init?.user_name ?? '',
    sshKeys: init?.authorized_ssh_keys ?? '',
    dnsServers: init?.dns_servers ?? '',
    dnsSearch: init?.dns_search ?? '',
    timezone: init?.timezone ?? '',
    regenerate: init?.regenerate_ssh_keys ?? null,
    nicConfs: (init?.nic_configurations ?? []).map((n) => ({
      id: rowId(),
      name: n.name,
      protocol: n.boot_protocol ?? 'dhcp',
      address: n.address ?? '',
      netmask: n.netmask ?? '',
      gateway: n.gateway ?? '',
    })),
    tags: tagRows(v?.tags),
    helper: v?.lifecycle_helper ?? true,
  };
}

const orNull = (v: string) => (v.trim() ? v.trim() : null);
const numOrNull = (v: string) => (v ? Number(v) : null);

function toData(f: Form, tags: Record<string, string>): LaunchTemplateData {
  const placement = f.affinity || f.hostIds.length || f.groupIds.length || f.labelIds.length;
  let initialization: Initialization | null = null;
  if (f.init) {
    initialization = {
      custom_script: f.script.trim() ? f.script : null,
      user_name: orNull(f.userName),
      authorized_ssh_keys: orNull(f.sshKeys),
      dns_servers: orNull(f.dnsServers),
      dns_search: orNull(f.dnsSearch),
      timezone: orNull(f.timezone),
      regenerate_ssh_keys: f.regenerate,
      nic_configurations: f.nicConfs.length
        ? f.nicConfs.map((n) => ({
            name: n.name.trim(),
            boot_protocol: n.protocol,
            address: n.protocol === 'static' ? orNull(n.address) : null,
            netmask: n.protocol === 'static' ? orNull(n.netmask) : null,
            gateway: n.protocol === 'static' ? orNull(n.gateway) : null,
          }))
        : null,
    };
  }
  return {
    description: orNull(f.description),
    template_id: f.templateId.trim(),
    cluster_id: orNull(f.clusterId),
    cpu: f.sizing === 'custom' ? numOrNull(f.cpu) : null,
    memory_gb: f.sizing === 'custom' ? numOrNull(f.memory) : null,
    instance_type_id: f.sizing === 'instanceType' ? orNull(f.instanceTypeId) : null,
    cpu_profile_id: orNull(f.cpuProfileId),
    disk_size_gb: numOrNull(f.disk),
    vnic_profiles: f.nics.map((n) => ({ nic: n.nic.trim(), vnic_profile_id: n.profileId.trim() })),
    placement: placement ? { affinity: f.affinity || null, host_ids: f.hostIds, affinity_group_ids: f.groupIds, affinity_label_ids: f.labelIds } : null,
    custom_properties: f.props.map((p) => ({ name: p.name.trim(), value: p.value })),
    initialization,
    tags,
    lifecycle_helper: f.helper,
  };
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[^\s{}]+)?)\s*\}\}/g;
const KNOWN = ['vm_name', 'vm_id', 'group', 'instance_token', 'api_url'];
const NAME_RE = /^[A-Za-z0-9_.-]+$/;

const unknownPlaceholders = (script: string) => [...new Set([...script.matchAll(PLACEHOLDER)].map((m) => m[1]).filter((p) => !KNOWN.includes(p) && !p.startsWith('tags.')))];

function dupes(names: string[]): string | undefined {
  const seen = new Set<string>();
  for (const n of names.map((x) => x.trim()).filter(Boolean)) {
    if (seen.has(n)) return n;
    seen.add(n);
  }
  return undefined;
}

type TabKey = 'general' | 'system' | 'network' | 'placement' | 'init' | 'properties';

/** A select of engine objects, or an ID field when the engine does not give the list. */
function EngineSelect({
  id,
  value,
  onChange,
  items,
  available,
  loading,
  empty,
  label = (x) => x.name,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  items: EngineItem[];
  available: boolean;
  loading: boolean;
  empty: string;
  label?: (x: EngineItem) => string;
  invalid?: boolean;
}) {
  const { t } = useT();
  if (!available) {
    return <TextInput id={id} value={value} onChange={(_e, v) => onChange(v.trim())} placeholder="00000000-0000-0000-0000-000000000000" validated={invalid ? 'error' : 'default'} />;
  }
  const known = items.some((x) => x.id === value);
  return (
    <FormSelect id={id} value={value} onChange={(_e, v) => onChange(v)} validated={invalid ? 'error' : 'default'}>
      <FormSelectOption value="" label={loading ? t('common.loading') : empty} />
      {value && !known && <FormSelectOption value={value} label={value} />}
      {items.map((x) => (
        <FormSelectOption key={x.id} value={x.id} label={label(x)} />
      ))}
    </FormSelect>
  );
}

/** Checkboxes of engine objects (hosts, affinity groups / labels), or IDs separated by commas. */
function CheckList({ id, items, selected, onChange, available }: { id: string; items: EngineItem[]; selected: string[]; onChange: (ids: string[]) => void; available: boolean }) {
  const { t } = useT();
  const [text, setText] = useState(selected.join(', '));
  if (!available) {
    return (
      <TextInput
        id={id}
        value={text}
        onChange={(_e, v) => {
          setText(v);
          onChange(v.split(/[\s,]+/).filter(Boolean));
        }}
        placeholder={t('lt.idsPlaceholder')}
      />
    );
  }
  const shown = [...items, ...selected.filter((s) => !items.some((x) => x.id === s)).map((s) => ({ id: s, name: s }))];
  if (!shown.length) return <span className="asg-muted">{t('lt.noneInCluster')}</span>;
  return (
    <div className="asg-checklist" data-testid={id}>
      {shown.map((x) => (
        <Checkbox
          key={x.id}
          id={`${id}-${x.name}`}
          label={x.name}
          isChecked={selected.includes(x.id)}
          onChange={(_e, on) => onChange(on ? [...selected, x.id] : selected.filter((s) => s !== x.id))}
        />
      ))}
    </div>
  );
}

function tabTitle(text: string, bad: boolean) {
  return (
    <>
      {bad && (
        <TabTitleIcon>
          <ExclamationCircleIcon color="var(--pf-v5-global--danger-color--100)" />
        </TabTitleIcon>
      )}
      <TabTitleText>{text}</TabTitleText>
    </>
  );
}

function kindHelp(kind: string, t: T) {
  return kind === 'ignition' ? t('lt.scriptHelpIgnition') : kind === 'sysprep' ? t('lt.scriptHelpSysprep') : t('lt.scriptHelpCloudInit');
}

/**
 * `template` given: a new version of it, from `source`. Else a new launch
 * template with its version 1.
 */
export function VersionDialog({
  template,
  source,
  onClose,
  onCreated,
}: {
  template?: LaunchTemplate;
  source?: LaunchTemplateVersion;
  onClose: () => void;
  onCreated?: (lt: LaunchTemplate, version: number) => void;
}) {
  const { t } = useT();
  const api = useApi();
  const notify = useNotify();
  const templates = useTemplates();
  const catalog = useCatalog();
  const existing = useLaunchTemplates();
  const [f, setF] = useState<Form>(() => fromVersion(source));
  const [tab, setTab] = useState<TabKey>('general');
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const isNew = !template;

  const tpl = templates.byId.get(f.templateId);
  const engineUp = !catalog.isError;
  const avail = (kind: CatalogKind) => engineUp && (catalog.isLoading || catalog.has(kind));
  const items = (kind: CatalogKind) => catalog.data?.[kind] ?? [];
  const clusterName = f.clusterId ? catalog.byId.get(f.clusterId)?.name : tpl?.cluster;
  const inCluster = (kind: CatalogKind) => items(kind).filter((x) => !clusterName || !x.cluster || x.cluster === clusterName);
  const kind = initKindOf(tpl?.os);

  const { tags, error: tagError } = rowsToTags(f.tags);
  const positive = (v: string) => (v && !(isInt(v) && Number(v) > 0) ? t('common.positive') : undefined);
  const badId = (v: string) => (v && !UUID_RE.test(v) ? t('lt.badId') : undefined);
  const unknown = f.init ? unknownPlaceholders(f.script) : [];
  const nicDupe = dupes(f.nics.map((n) => n.nic));
  const confDupe = dupes(f.nicConfs.map((n) => n.name));
  const errors: Record<string, string | undefined> = {
    name: isNew ? (!f.name.trim() ? t('common.required') : !NAME_RE.test(f.name.trim()) ? t('group.namingChars') : existing.data?.some((x) => x.name === f.name.trim()) ? t('lt.nameTaken') : undefined) : undefined,
    template: !UUID_RE.test(f.templateId.trim()) ? (engineUp && !templates.isError ? t('lt.chooseTemplate') : t('lt.templateIdHelp')) : undefined,
    cluster: badId(f.clusterId),
    cpu: f.sizing === 'custom' ? positive(f.cpu) : undefined,
    memory: f.sizing === 'custom' ? positive(f.memory) : undefined,
    custom: f.sizing === 'custom' && !f.cpu && !f.memory ? t('lt.customNeedsValue') : undefined,
    instanceType: f.sizing === 'instanceType' ? (!f.instanceTypeId ? t('lt.chooseInstanceType') : badId(f.instanceTypeId)) : undefined,
    cpuProfile: badId(f.cpuProfileId),
    disk: positive(f.disk),
    nics: f.nics.some((n) => !n.nic.trim() || !n.profileId) ? t('lt.nicIncomplete') : nicDupe ? t('lt.nicTwice', { nic: nicDupe }) : f.nics.some((n) => badId(n.profileId)) ? t('lt.badId') : undefined,
    props: f.props.some((p) => !p.name.trim()) ? t('lt.propNameRequired') : undefined,
    script: unknown.length ? t('lt.unknownPlaceholders', { names: unknown.join(', ') }) : undefined,
    nicConfs: f.init
      ? f.nicConfs.some((n) => !n.name.trim())
        ? t('lt.nicConfName')
        : confDupe
          ? t('lt.nicTwice', { nic: confDupe })
          : f.nicConfs.some((n) => n.protocol === 'static' && (!n.address.trim() || !n.netmask.trim()))
            ? t('lt.staticNeeds')
            : undefined
      : undefined,
    tags: !tagError ? undefined : tagError.kind === 'keyRequired' ? t('group.tagKeyRequired') : t('group.tagDuplicate', { key: tagError.key }),
  };
  const tabOf: Record<string, TabKey> = {
    name: 'general',
    template: 'general',
    tags: 'general',
    cluster: 'system',
    cpu: 'system',
    memory: 'system',
    custom: 'system',
    instanceType: 'system',
    cpuProfile: 'system',
    disk: 'system',
    nics: 'network',
    nicConfs: 'init',
    script: 'init',
    props: 'properties',
  };
  const bad = (k: TabKey) => Object.entries(errors).some(([e, v]) => v && tabOf[e] === k && (e !== 'template' || f.templateId !== '' || !isNew) && (e !== 'name' || f.name !== ''));
  const valid = !Object.values(errors).some(Boolean);

  const save = useApiMutation(
    async (): Promise<{ lt: LaunchTemplate; version: LaunchTemplateVersion | null }> => {
      const data = toData(f, tags);
      if (isNew) {
        const lt = (await api.asg.POST('/v2/launch-templates', { body: { name: f.name.trim(), description: orNull(f.ltDescription), version: data } })).data!;
        return { lt, version: null };
      }
      const version = (
        await api.asg.POST('/v2/launch-templates/{launch_template_id}/versions', {
          params: { path: { launch_template_id: template.id } },
          body: { ...data, source_version: source?.version_number ?? null },
        })
      ).data!;
      return { lt: template, version };
    },
    {
      invalidate: [keys.launchTemplates],
      success: (_a, r) => (r.version ? t('lt.versionCreated', { n: r.version.version_number, name: r.lt.name }) : t('common.created', { kind: t('kind.launchTemplate'), name: r.lt.name })),
    },
  );

  const fieldErr = (k: string) => errors[k] && fieldError(errors[k], k);
  const tplLabel = (x: EngineTemplate) => `${templateName(x)} — ${templateDetails(x, t)}`;

  const general = (
    <>
      {isNew && (
        <>
          <FormGroup label={t('common.name')} fieldId="lt-name" isRequired>
            <TextInput id="lt-name" value={f.name} onChange={(_e, v) => set('name', v)} autoFocus validated={errors.name && f.name ? 'error' : 'default'} />
            {f.name && fieldErr('name')}
          </FormGroup>
          <FormGroup label={t('common.description')} fieldId="lt-description">
            <TextInput id="lt-description" value={f.ltDescription} onChange={(_e, v) => set('ltDescription', v)} />
          </FormGroup>
        </>
      )}
      <FormGroup label={t('lt.versionDescription')} fieldId="version-description">
        <TextInput id="version-description" value={f.description} onChange={(_e, v) => set('description', v)} placeholder={t('lt.versionDescriptionPlaceholder')} />
      </FormGroup>
      <FormGroup label={t('lt.template')} fieldId="version-template" isRequired>
        {!templates.isError ? (
          <FormSelect id="version-template" value={f.templateId} onChange={(_e, v) => set('templateId', v)} validated={errors.template && f.templateId ? 'error' : 'default'}>
            <FormSelectOption value="" label={templates.isLoading ? t('common.loading') : t('lt.chooseTemplate')} isPlaceholder isDisabled />
            {f.templateId && !tpl && <FormSelectOption value={f.templateId} label={f.templateId} />}
            {(templates.data ?? []).map((x) => (
              <FormSelectOption key={x.id} value={x.id} label={tplLabel(x)} />
            ))}
          </FormSelect>
        ) : (
          <TextInput id="version-template" value={f.templateId} onChange={(_e, v) => set('templateId', v.trim())} placeholder="00000000-0000-0000-0000-000000000000" />
        )}
        {templates.isError ? fieldHelp(t('lt.templateIdHelp')) : tpl ? fieldHelp(t('lt.templateHelp', { os: tpl.os ?? '?', kind: t(`lt.init.${kind}`) })) : null}
      </FormGroup>
      <FormGroup label={t('lt.tags')} fieldId="version-tags" role="group">
        <TagsEditor id="version-tag" rows={f.tags} onChange={(rows) => set('tags', rows)} errorRow={tagError?.row} />
        {errors.tags ? fieldError(errors.tags, 'tags') : fieldHelp(t('lt.tagsHelp'))}
      </FormGroup>
    </>
  );

  const system = (
    <>
      <FormGroup label={t('lt.cluster')} fieldId="version-cluster">
        <EngineSelect
          id="version-cluster"
          value={f.clusterId}
          onChange={(v) => set('clusterId', v)}
          items={items('clusters')}
          available={avail('clusters')}
          loading={catalog.isLoading}
          empty={tpl?.cluster ? `${t('lt.asTemplate')} (${tpl.cluster})` : t('lt.asTemplate')}
          invalid={!!errors.cluster}
        />
        {fieldErr('cluster') || fieldHelp(t('lt.clusterHelp'))}
      </FormGroup>
      <FormGroup label={t('lt.size')} fieldId="version-sizing" role="radiogroup">
        <Radio
          id="version-sizing-template"
          name="version-sizing"
          label={tpl?.cpus ? `${t('lt.sizeTemplate')} (${t('common.vcpus', { n: tpl.cpus })} · ${t('common.gib', { n: +((tpl.memoryMiB ?? 0) / 1024).toFixed(1) })})` : t('lt.sizeTemplate')}
          isChecked={f.sizing === 'template'}
          onChange={() => set('sizing', 'template')}
        />
        <Radio id="version-sizing-custom" name="version-sizing" label={t('lt.sizeCustom')} isChecked={f.sizing === 'custom'} onChange={() => set('sizing', 'custom')} />
        <Radio id="version-sizing-type" name="version-sizing" label={t('lt.sizeInstanceType')} description={t('lt.sizeInstanceTypeHelp')} isChecked={f.sizing === 'instanceType'} onChange={() => set('sizing', 'instanceType')} />
      </FormGroup>
      {f.sizing === 'custom' && (
        <>
          <FormGroup label={t('lt.cpu')} fieldId="version-cpu">
            <Narrow>
              <TextInput id="version-cpu" value={f.cpu} onChange={(_e, v) => set('cpu', digits(v))} placeholder={tpl?.cpus ? String(tpl.cpus) : ''} validated={errors.cpu ? 'error' : 'default'} />
            </Narrow>
            {fieldErr('cpu') || fieldHelp(t('lt.emptyTemplate'))}
          </FormGroup>
          <FormGroup label={t('lt.memoryGib')} fieldId="version-memory">
            <Narrow>
              <TextInput id="version-memory" value={f.memory} onChange={(_e, v) => set('memory', digits(v))} placeholder={tpl?.memoryMiB ? String(Math.round(tpl.memoryMiB / 1024)) : ''} validated={errors.memory ? 'error' : 'default'} />
            </Narrow>
            {fieldErr('memory') || fieldErr('custom') || fieldHelp(t('lt.emptyTemplate'))}
          </FormGroup>
        </>
      )}
      {f.sizing === 'instanceType' && (
        <FormGroup label={t('lt.instanceType')} fieldId="version-instance-type" isRequired>
          <EngineSelect
            id="version-instance-type"
            value={f.instanceTypeId}
            onChange={(v) => set('instanceTypeId', v)}
            items={items('instanceTypes')}
            available={avail('instanceTypes')}
            loading={catalog.isLoading}
            empty={t('lt.chooseInstanceType')}
            label={(x) => `${x.name} — ${t('common.vcpus', { n: x.cpus ?? 1 })} · ${t('common.gib', { n: +((x.memoryMiB ?? 0) / 1024).toFixed(1) })}`}
            invalid={!!errors.instanceType && !!f.instanceTypeId}
          />
          {f.instanceTypeId ? fieldErr('instanceType') : null}
        </FormGroup>
      )}
      <FormGroup label={t('lt.cpuProfile')} fieldId="version-cpu-profile">
        <EngineSelect
          id="version-cpu-profile"
          value={f.cpuProfileId}
          onChange={(v) => set('cpuProfileId', v)}
          items={inCluster('cpuProfiles')}
          available={avail('cpuProfiles')}
          loading={catalog.isLoading}
          empty={t('lt.clusterDefault')}
          label={(x) => (x.cluster ? `${x.name} (${x.cluster})` : x.name)}
          invalid={!!errors.cpuProfile}
        />
        {fieldErr('cpuProfile')}
      </FormGroup>
      <FormGroup label={t('lt.diskGib')} fieldId="version-disk">
        <Narrow>
          <TextInput id="version-disk" value={f.disk} onChange={(_e, v) => set('disk', digits(v))} validated={errors.disk ? 'error' : 'default'} />
        </Narrow>
        {fieldErr('disk') || fieldHelp(t('lt.diskHelp'))}
      </FormGroup>
    </>
  );

  const network = (
    <FormGroup label={t('lt.vnics')} fieldId="version-nics" role="group">
      <RowsEditor<NicRow>
        id="nic"
        rows={f.nics}
        onChange={(rows) => set('nics', rows)}
        make={() => ({ nic: `nic${f.nics.length + 1}`, profileId: '' })}
        addLabel={t('lt.nicAdd')}
        removeLabel={t('lt.nicRemove')}
        render={(r, i, update) => (
          <>
            <FlexItem style={{ width: 120 }}>
              <TextInput id={`nic-name-${i}`} aria-label={t('lt.nicName')} placeholder="nic1" value={r.nic} onChange={(_e, v) => update({ nic: v })} />
            </FlexItem>
            <FlexItem flex={{ default: 'flex_1' }}>
              <EngineSelect
                id={`nic-profile-${i}`}
                value={r.profileId}
                onChange={(v) => update({ profileId: v })}
                items={items('vnicProfiles')}
                available={avail('vnicProfiles')}
                loading={catalog.isLoading}
                empty={t('lt.chooseVnicProfile')}
                label={(x) => (x.network ? `${x.name} (${x.network})` : x.name)}
              />
            </FlexItem>
          </>
        )}
      />
      {fieldErr('nics') || fieldHelp(t('lt.vnicsHelp'))}
    </FormGroup>
  );

  const placement = (
    <>
      <FormGroup label={t('lt.migration')} fieldId="version-affinity">
        <Narrow width={360}>
          <FormSelect id="version-affinity" value={f.affinity} onChange={(_e, v) => set('affinity', v as Affinity)}>
            <FormSelectOption value="" label={t('lt.asTemplate')} />
            <FormSelectOption value="migratable" label={t('lt.affinity.migratable')} />
            <FormSelectOption value="user_migratable" label={t('lt.affinity.user_migratable')} />
            <FormSelectOption value="pinned" label={t('lt.affinity.pinned')} />
          </FormSelect>
        </Narrow>
      </FormGroup>
      <FormGroup label={t('lt.hosts')} fieldId="placement-host" role="group">
        <CheckList id="placement-host" items={inCluster('hosts')} selected={f.hostIds} onChange={(v) => set('hostIds', v)} available={avail('hosts')} />
        {fieldHelp(t('lt.hostsHelp', { cluster: clusterName ?? '?' }))}
      </FormGroup>
      <FormGroup label={t('lt.affinityGroups')} fieldId="placement-group" role="group">
        <CheckList id="placement-group" items={inCluster('affinityGroups')} selected={f.groupIds} onChange={(v) => set('groupIds', v)} available={avail('affinityGroups')} />
        {fieldHelp(t('lt.affinityGroupsHelp'))}
      </FormGroup>
      <FormGroup label={t('lt.affinityLabels')} fieldId="placement-label" role="group">
        <CheckList id="placement-label" items={items('affinityLabels')} selected={f.labelIds} onChange={(v) => set('labelIds', v)} available={avail('affinityLabels')} />
      </FormGroup>
    </>
  );

  const init = (
    <>
      <FormGroup fieldId="version-helper">
        <Checkbox
          id="version-helper"
          label={t('lt.lifecycleHelper')}
          description={kind === 'sysprep' || kind === 'ignition' ? t('lt.lifecycleHelperNotForKind') : t('lt.lifecycleHelperHelp')}
          isChecked={f.helper}
          onChange={(_e, v) => set('helper', v)}
        />
      </FormGroup>
      <FormGroup fieldId="version-init">
        <Checkbox id="version-init" label={t('lt.initOverride')} description={t('lt.initOverrideHelp')} isChecked={f.init} onChange={(_e, v) => set('init', v)} />
      </FormGroup>
      {f.init && (
        <>
          <FormGroup label={t('lt.customScript')} fieldId="version-script">
            <TextArea
              id="version-script"
              className="asg-script-input"
              value={f.script}
              onChange={(_e, v) => set('script', v)}
              rows={10}
              resizeOrientation="vertical"
              spellCheck={false}
              validated={errors.script ? 'error' : 'default'}
            />
            {fieldErr('script') || fieldHelp(`${kindHelp(kind, t)} ${t('lt.placeholders')}`)}
          </FormGroup>
          <FormSection title={t('lt.initFields')}>
            <FormGroup label={t('lt.userName')} fieldId="version-user">
              <Narrow width={260}>
                <TextInput id="version-user" value={f.userName} onChange={(_e, v) => set('userName', v)} />
              </Narrow>
            </FormGroup>
            <FormGroup label={t('lt.sshKeys')} fieldId="version-ssh">
              <TextArea id="version-ssh" value={f.sshKeys} onChange={(_e, v) => set('sshKeys', v)} rows={2} resizeOrientation="vertical" />
            </FormGroup>
            <FormGroup fieldId="version-regenerate">
              <Checkbox id="version-regenerate" label={t('lt.regenerateSshKeys')} isChecked={f.regenerate ?? true} onChange={(_e, v) => set('regenerate', v)} />
            </FormGroup>
            <FormGroup label={t('lt.dnsServers')} fieldId="version-dns">
              <TextInput id="version-dns" value={f.dnsServers} onChange={(_e, v) => set('dnsServers', v)} placeholder="10.0.0.53 10.0.1.53" />
            </FormGroup>
            <FormGroup label={t('lt.dnsSearch')} fieldId="version-dns-search">
              <TextInput id="version-dns-search" value={f.dnsSearch} onChange={(_e, v) => set('dnsSearch', v)} placeholder="example.com" />
            </FormGroup>
            <FormGroup label={t('lt.timezone')} fieldId="version-timezone">
              <Narrow width={260}>
                <TextInput id="version-timezone" value={f.timezone} onChange={(_e, v) => set('timezone', v)} placeholder={kind === 'sysprep' ? 'W. Europe Standard Time' : 'Europe/Berlin'} />
              </Narrow>
            </FormGroup>
            <FormGroup label={t('lt.nicConfigurations')} fieldId="version-nic-conf" role="group">
              <RowsEditor<NicConfRow>
                id="nic-conf"
                rows={f.nicConfs}
                onChange={(rows) => set('nicConfs', rows)}
                make={() => ({ name: 'eth0', protocol: 'dhcp', address: '', netmask: '', gateway: '' })}
                addLabel={t('lt.nicConfAdd')}
                removeLabel={t('lt.nicConfRemove')}
                render={(r, i, update) => (
                  <>
                    <FlexItem style={{ width: 90 }}>
                      <TextInput id={`nic-conf-name-${i}`} aria-label={t('lt.nicName')} value={r.name} onChange={(_e, v) => update({ name: v })} />
                    </FlexItem>
                    <FlexItem style={{ width: 110 }}>
                      <FormSelect id={`nic-conf-protocol-${i}`} aria-label={t('lt.bootProtocol')} value={r.protocol} onChange={(_e, v) => update({ protocol: v as BootProtocol })}>
                        <FormSelectOption value="dhcp" label="DHCP" />
                        <FormSelectOption value="static" label={t('lt.static')} />
                        <FormSelectOption value="none" label={t('lt.noneProtocol')} />
                      </FormSelect>
                    </FlexItem>
                    {r.protocol === 'static' && (
                      <>
                        <FlexItem flex={{ default: 'flex_1' }}>
                          <TextInput id={`nic-conf-address-${i}`} aria-label={t('lt.address')} placeholder={t('lt.address')} value={r.address} onChange={(_e, v) => update({ address: v })} />
                        </FlexItem>
                        <FlexItem flex={{ default: 'flex_1' }}>
                          <TextInput id={`nic-conf-netmask-${i}`} aria-label={t('lt.netmask')} placeholder={t('lt.netmask')} value={r.netmask} onChange={(_e, v) => update({ netmask: v })} />
                        </FlexItem>
                        <FlexItem flex={{ default: 'flex_1' }}>
                          <TextInput id={`nic-conf-gateway-${i}`} aria-label={t('lt.gateway')} placeholder={t('lt.gateway')} value={r.gateway} onChange={(_e, v) => update({ gateway: v })} />
                        </FlexItem>
                      </>
                    )}
                  </>
                )}
              />
              {fieldErr('nicConfs') || fieldHelp(f.nicConfs.some((n) => n.protocol === 'static') ? t('lt.staticWarning') : t('lt.nicConfHelp'))}
            </FormGroup>
          </FormSection>
        </>
      )}
      {!f.init && fieldHelp(tpl ? t('lt.initFromTemplate') : '')}
    </>
  );

  const properties = (
    <FormGroup label={t('lt.customProperties')} fieldId="version-props" role="group">
      <RowsEditor<PropRow>
        id="prop"
        rows={f.props}
        onChange={(rows) => set('props', rows)}
        make={() => ({ name: '', value: '' })}
        addLabel={t('lt.propAdd')}
        removeLabel={t('lt.propRemove')}
        render={(r, i, update) => (
          <>
            <FlexItem flex={{ default: 'flex_1' }}>
              <TextInput id={`prop-name-${i}`} aria-label={t('lt.propName')} placeholder={t('lt.propName')} value={r.name} onChange={(_e, v) => update({ name: v })} />
            </FlexItem>
            <FlexItem flex={{ default: 'flex_2' }}>
              <TextInput id={`prop-value-${i}`} aria-label={t('lt.propValue')} placeholder={t('lt.propValue')} value={r.value} onChange={(_e, v) => update({ value: v })} />
            </FlexItem>
          </>
        )}
      />
      {fieldErr('props') || fieldHelp(t('lt.propsHelp'))}
    </FormGroup>
  );

  const tabs: [TabKey, string, ReactNode][] = [
    ['general', t('common.general'), general],
    ['system', t('lt.tabSystem'), system],
    ['network', t('lt.tabNetwork'), network],
    ['placement', t('lt.tabPlacement'), placement],
    ['init', t('lt.tabInit'), init],
    ['properties', t('lt.tabProperties'), properties],
  ];

  const title = isNew ? t('lt.newTitle') : source ? t('lt.newVersionFrom', { name: template.name, n: source.version_number }) : t('lt.newVersionTitle', { name: template.name });

  return (
    <FormModal
      id="version"
      title={title}
      isOpen
      onClose={onClose}
      onSubmit={async () => {
        const r = await save.mutateAsync(undefined);
        for (const w of r.version?.warnings ?? []) notify.warning(w);
        onCreated?.(r.lt, r.version?.version_number ?? 1);
      }}
      canSubmit={valid}
      variant="large"
    >
      <Tabs activeKey={tab} onSelect={(_e, k) => setTab(k as TabKey)} className="asg-dialog-tabs" data-testid="version-tabs">
        {tabs.map(([key, text]) => (
          <Tab key={key} eventKey={key} title={tabTitle(text, bad(key))} data-testid={`vtab-${key}`} />
        ))}
      </Tabs>
      <div className="asg-dialog-tab" data-testid={`vtab-content-${tab}`}>
        {tabs.find(([k]) => k === tab)![2]}
      </div>
    </FormModal>
  );
}
