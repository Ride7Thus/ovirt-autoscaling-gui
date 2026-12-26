// New / Edit group. The template comes from the engine (GET /api/engine/templates
// of the BFF); without the engine API its ID is typed in. Edit sends only the
// fields that changed; clearing vCPUs or RAM sends null: the template's again.
import { Checkbox, FormGroup, FormSection, FormSelect, FormSelectOption, Radio, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import { instanceName, type Group, type GroupCreate, type GroupUpdate, type ScalingMode } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useProfiles, useTemplates } from '../../app/data';
import { profileLabel, templateDetails, templateName } from '../../app/format';
import { FormModal } from '../../components/Dialogs';
import { rowsToTags, tagRows, TagsEditor, type TagRow } from '../../components/TagsEditor';
import { useT } from '../../i18n';
import { digits, fieldError, fieldHelp, isInt, Narrow, UUID_RE } from './fields';

interface State {
  name: string;
  templateId: string;
  profileId: string;
  naming: string;
  min: string;
  max: string;
  desired: string;
  mode: ScalingMode;
  vmCpu: string;
  vmRam: string;
  k8s: boolean;
  softScaleDown: boolean;
  tags: TagRow[];
}

function fromGroup(g?: Group): State {
  return {
    name: g?.name ?? '',
    templateId: g?.template_id ?? '',
    profileId: g?.cluster_configuration_profile_id ?? '',
    naming: g?.naming_template ?? '',
    min: String(g?.min_size ?? 1),
    max: String(g?.max_size ?? 3),
    desired: String(g?.desired_capacity ?? 1),
    mode: g?.scaling_mode ?? 'manual',
    vmCpu: g?.vm_cpu != null ? String(g.vm_cpu) : '',
    vmRam: g?.vm_ram != null ? String(g.vm_ram) : '',
    k8s: g?.kubernetes_node ?? false,
    softScaleDown: g?.soft_scale_down_enabled ?? true,
    tags: tagRows(g?.tags),
  };
}

const NAME_RE = /^[A-Za-z0-9_.-]+$/;

export function GroupDialog({ group, onClose, onCreated }: { group?: Group; onClose: () => void; onCreated?: (g: Group) => void }) {
  const { t } = useT();
  const api = useApi();
  const templates = useTemplates();
  const profiles = useProfiles();
  const [s, setS] = useState<State>(() => fromGroup(group));
  const set = <K extends keyof State>(k: K, v: State[K]) => setS((x) => ({ ...x, [k]: v }));
  const isNew = !group;
  const engine = !templates.isError;

  const min = Number(s.min);
  const max = Number(s.max);
  const desired = Number(s.desired);
  const { tags, error: tagError } = rowsToTags(s.tags);
  const errors = {
    name: !s.name.trim() ? t('common.required') : undefined,
    template: !UUID_RE.test(s.templateId.trim()) ? (engine ? t('group.chooseTemplate') : t('group.templateIdHelp')) : undefined,
    profile: !s.profileId ? t('group.chooseProfile') : undefined,
    naming: !s.naming.trim() ? t('common.required') : !NAME_RE.test(s.naming.trim()) ? t('group.namingChars') : undefined,
    min: !isInt(s.min) ? t('common.required') : undefined,
    max: !isInt(s.max) ? t('common.required') : isInt(s.min) && min > max ? t('group.minMax') : undefined,
    desired: !isInt(s.desired) ? t('common.required') : isInt(s.min) && isInt(s.max) && min <= max && (desired < min || desired > max) ? t('group.desiredRange', { min, max }) : undefined,
    vmCpu: s.vmCpu && !(isInt(s.vmCpu) && Number(s.vmCpu) > 0) ? t('common.positive') : undefined,
    vmRam: s.vmRam && !(isInt(s.vmRam) && Number(s.vmRam) > 0) ? t('common.positive') : undefined,
    tags: !tagError ? undefined : tagError.kind === 'keyRequired' ? t('group.tagKeyRequired') : t('group.tagDuplicate', { key: tagError.key }),
  };
  const valid = !Object.values(errors).some(Boolean);

  const save = useApiMutation(
    async (): Promise<Group> => {
      const full: GroupCreate = {
        name: s.name.trim(),
        template_id: s.templateId.trim(),
        cluster_configuration_profile_id: s.profileId,
        naming_template: s.naming.trim(),
        min_size: min,
        max_size: max,
        desired_capacity: desired,
        scaling_mode: s.mode,
        vm_cpu: s.vmCpu ? Number(s.vmCpu) : null,
        vm_ram: s.vmRam ? Number(s.vmRam) : null,
        kubernetes_node: s.k8s,
        soft_scale_down_enabled: s.softScaleDown,
        tags,
      };
      if (isNew) return (await api.asg.POST('/v2/groups', { body: full })).data!;
      const before = fromGroup(group);
      const changed: GroupUpdate = {};
      const diff = <K extends keyof GroupUpdate>(k: K, f: Exclude<keyof State, 'tags'>) => {
        if (s[f] !== before[f]) changed[k] = full[k as keyof GroupCreate] as GroupUpdate[K];
      };
      diff('name', 'name');
      diff('template_id', 'templateId');
      diff('cluster_configuration_profile_id', 'profileId');
      diff('naming_template', 'naming');
      diff('min_size', 'min');
      diff('max_size', 'max');
      diff('desired_capacity', 'desired');
      diff('scaling_mode', 'mode');
      diff('vm_cpu', 'vmCpu');
      diff('vm_ram', 'vmRam');
      diff('kubernetes_node', 'k8s');
      diff('soft_scale_down_enabled', 'softScaleDown');
      if (JSON.stringify(tags) !== JSON.stringify(group.tags ?? {})) changed.tags = tags;
      if (!Object.keys(changed).length) return group;
      return (await api.asg.PATCH('/v2/groups/{group_id}', { params: { path: { group_id: group.id } }, body: changed })).data!;
    },
    {
      invalidate: [keys.groups],
      success: (_a, g) => t(isNew ? 'common.created' : 'common.updated', { kind: t('kind.group'), name: g.name }),
    },
  );

  const tplKnown = templates.byId.has(s.templateId);
  const tpl = templates.byId.get(s.templateId);
  const shown = (k: keyof typeof errors) => (k === 'template' || k === 'profile' ? !isNew || s[k === 'template' ? 'templateId' : 'profileId'] !== '' : true);

  return (
    <FormModal
      id="group"
      title={t(isNew ? 'group.newTitle' : 'group.editTitle')}
      isOpen
      onClose={onClose}
      onSubmit={async () => {
        const g = await save.mutateAsync(undefined);
        if (isNew) onCreated?.(g);
      }}
      canSubmit={valid}
      variant="large"
    >
      <FormGroup label={t('common.name')} fieldId="group-name" isRequired>
        <TextInput id="group-name" value={s.name} onChange={(_e, v) => set('name', v)} isRequired autoFocus />
      </FormGroup>
      <FormGroup label={t('group.template')} fieldId="group-template" isRequired>
        {engine ? (
          <FormSelect id="group-template" value={s.templateId} onChange={(_e, v) => set('templateId', v)} validated={errors.template && shown('template') ? 'error' : 'default'}>
            <FormSelectOption value="" label={templates.isLoading ? t('common.loading') : t('group.chooseTemplate')} isPlaceholder isDisabled />
            {!tplKnown && s.templateId && <FormSelectOption value={s.templateId} label={s.templateId} />}
            {(templates.data ?? []).map((x) => (
              <FormSelectOption key={x.id} value={x.id} label={`${templateName(x)} — ${templateDetails(x, t)}`} />
            ))}
          </FormSelect>
        ) : (
          <TextInput id="group-template" value={s.templateId} onChange={(_e, v) => set('templateId', v)} placeholder="00000000-0000-0000-0000-000000000000" validated={errors.template && s.templateId ? 'error' : 'default'} />
        )}
        {!engine && fieldHelp(t('group.templateIdHelp'))}
      </FormGroup>
      <FormGroup label={t('group.profile')} fieldId="group-profile" isRequired>
        <FormSelect id="group-profile" value={s.profileId} onChange={(_e, v) => set('profileId', v)}>
          <FormSelectOption value="" label={profiles.data?.length === 0 ? t('group.noProfiles') : t('group.chooseProfile')} isPlaceholder isDisabled />
          {(profiles.data ?? []).map((p) => (
            <FormSelectOption key={p.id} value={p.id} label={`${profileLabel(p, t)} (${p.id.slice(0, 8)})`} />
          ))}
        </FormSelect>
        {fieldHelp(t('group.profileHelp'))}
      </FormGroup>
      <FormGroup label={t('group.naming')} fieldId="group-naming" isRequired>
        <Narrow width={260}>
          <TextInput id="group-naming" value={s.naming} onChange={(_e, v) => set('naming', v)} placeholder="web" validated={errors.naming && s.naming ? 'error' : 'default'} />
        </Narrow>
        {errors.naming && s.naming ? fieldError(errors.naming, 'naming') : fieldHelp(t('group.namingHelp', { example: instanceName(s.naming.trim() || 'web', '000000-3f9a2c') }))}
      </FormGroup>

      <FormSection title={t('group.sectionSize')}>
        <FormGroup label={t('group.min')} fieldId="group-min" isRequired>
          <Narrow>
            <TextInput id="group-min" value={s.min} onChange={(_e, v) => set('min', digits(v))} />
          </Narrow>
        </FormGroup>
        <FormGroup label={t('group.max')} fieldId="group-max" isRequired>
          <Narrow>
            <TextInput id="group-max" value={s.max} onChange={(_e, v) => set('max', digits(v))} validated={errors.max ? 'error' : 'default'} />
          </Narrow>
          {errors.max && fieldError(errors.max, 'max')}
        </FormGroup>
        <FormGroup label={t('group.desired')} fieldId="group-desired" isRequired>
          <Narrow>
            <TextInput id="group-desired" value={s.desired} onChange={(_e, v) => set('desired', digits(v))} validated={errors.desired ? 'error' : 'default'} />
          </Narrow>
          {errors.desired ? fieldError(errors.desired, 'desired') : fieldHelp(t('group.desiredHelp'))}
        </FormGroup>
        <FormGroup label={t('group.mode')} fieldId="group-mode" role="radiogroup" isInline>
          <Radio id="group-mode-manual" name="group-mode" label={t('group.modeManual')} description={t('group.modeManualHelp')} isChecked={s.mode === 'manual'} onChange={() => set('mode', 'manual')} />
          <Radio id="group-mode-metrics" name="group-mode" label={t('group.modeMetrics')} description={t('group.modeMetricsHelp')} isChecked={s.mode === 'metrics'} onChange={() => set('mode', 'metrics')} />
        </FormGroup>
      </FormSection>

      <FormSection title={t('group.sectionVm')}>
        <FormGroup label={t('group.vmCpu')} fieldId="group-cpu">
          <Narrow>
            <TextInput id="group-cpu" value={s.vmCpu} onChange={(_e, v) => set('vmCpu', digits(v))} placeholder={tpl?.cpus ? String(tpl.cpus) : ''} />
          </Narrow>
          {fieldHelp(t('group.vmCpuHelp'))}
        </FormGroup>
        <FormGroup label={t('group.vmRam')} fieldId="group-ram">
          <Narrow>
            <TextInput id="group-ram" value={s.vmRam} onChange={(_e, v) => set('vmRam', digits(v))} placeholder={tpl?.memoryMiB ? String(Math.round(tpl.memoryMiB / 1024)) : ''} />
          </Narrow>
          {fieldHelp(t('group.vmRamHelp'))}
        </FormGroup>
        <FormGroup fieldId="group-k8s">
          <Checkbox id="group-k8s" label={t('group.kubernetes')} description={t('group.kubernetesHelp')} isChecked={s.k8s} onChange={(_e, v) => set('k8s', v)} />
        </FormGroup>
        <FormGroup fieldId="group-soft">
          <Checkbox id="group-soft" label={t('group.softScaleDown')} description={t('group.softScaleDownHelp')} isChecked={s.softScaleDown} onChange={(_e, v) => set('softScaleDown', v)} />
        </FormGroup>
        <FormGroup label={t('group.tags')} fieldId="group-tags" role="group">
          <TagsEditor id="tag" rows={s.tags} onChange={(rows) => set('tags', rows)} errorRow={tagError?.row} />
          {errors.tags ? fieldError(errors.tags, 'tags') : fieldHelp(t('group.tagsHelp'))}
        </FormGroup>
      </FormSection>
    </FormModal>
  );
}
