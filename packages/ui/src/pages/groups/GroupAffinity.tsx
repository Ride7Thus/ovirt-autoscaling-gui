// The affinity of a group: on which hosts its VMs run. An affinity group the
// service makes for the group, or existing ones of the engine. The section of
// the group dialog, with what a hard rule needs of the hosts of the cluster,
// and the views of the group and instance pages.
import { FormSection, Tooltip } from '@patternfly/react-core';
import type { EngineItem, Group, GroupAffinity, GroupAffinityGroup } from '@asg-ui/shared';
import { useCatalog, useGroupAffinityGroups, useLaunchVersion, useTemplates } from '../../app/data';
import { Mono, Muted, Tag } from '../../components/Bits';
import { CheckList } from '../../components/EngineFields';
import { ExternalLink, target } from '../../components/External';
import { Checkbox, FormGroup, Radio } from '../../components/Help';
import { useT, type T } from '../../i18n';
import { fieldError, fieldWarning, UUID_RE } from './fields';

export interface AffinityState {
  kind: 'none' | 'own' | 'existing';
  rule: 'spread' | 'together';
  enforcing: boolean;
  ids: string[];
}

/** A new rule is soft: the VMs start in any case. */
export function affinityState(a: GroupAffinity | null | undefined): AffinityState {
  return {
    kind: a?.rule ? 'own' : a?.affinity_group_ids?.length ? 'existing' : 'none',
    rule: a?.rule ?? 'spread',
    enforcing: a?.enforcing ?? false,
    ids: a?.affinity_group_ids ?? [],
  };
}

/** The setting as the API takes it. */
export function affinitySetting(s: AffinityState): GroupAffinity | null {
  if (s.kind === 'own') return { rule: s.rule, enforcing: s.enforcing };
  return s.kind === 'existing' ? { affinity_group_ids: s.ids } : null;
}

export function affinityError(s: AffinityState, t: T): string | undefined {
  if (s.kind !== 'existing') return undefined;
  if (!s.ids.length) return t('group.affinityChoose');
  return s.ids.some((x) => !UUID_RE.test(x)) ? t('lt.badId') : undefined;
}

/** "on different hosts, hard rule" */
function ruleText(rule: 'spread' | 'together', enforcing: boolean | undefined, t: T): string {
  return t('group.affinityValue', { rule: t(rule === 'spread' ? 'group.affinitySpreadText' : 'group.affinityTogetherText'), strict: t(enforcing ? 'group.affinityHardText' : 'group.affinitySoftText') });
}

/** The rule of an existing affinity group; nothing when it has none between VMs. */
const itemRule = (x: EngineItem, t: T) => (x.rule ? ruleText(x.rule, x.enforcing, t) : undefined);

/** The section of the group dialog; the affinity groups and hosts are those of the cluster the VMs are launched in. */
export function AffinitySection({
  value,
  onChange,
  groupName,
  ltId,
  ltVersion,
  max,
  error,
}: {
  value: AffinityState;
  onChange: (v: AffinityState) => void;
  groupName: string;
  ltId: string;
  ltVersion: string;
  /** the maximum size in the dialog (undefined: not a number) */
  max: number | undefined;
  error: string | undefined;
}) {
  const { t } = useT();
  const catalog = useCatalog();
  const templates = useTemplates();
  const version = useLaunchVersion(ltId || undefined, ltVersion).data;
  const cluster = version && (version.cluster_id ? catalog.byId.get(version.cluster_id)?.name : templates.byId.get(version.template_id)?.cluster);
  const set = (x: Partial<AffinityState>) => onChange({ ...value, ...x });

  const all = catalog.data?.affinityGroups ?? [];
  // one the service keeps for a group takes no other VMs; a chosen one of another cluster stays to be seen
  const offered = all.filter((x) => value.ids.includes(x.id) || (!x.managed && (!cluster || x.cluster === cluster)));
  const chosen = all.filter((x) => value.ids.includes(x.id) && x.rule);
  const spread = value.kind === 'own' ? value.rule === 'spread' && value.enforcing : value.kind === 'existing' && chosen.some((x) => x.rule === 'spread' && x.enforcing);
  const hosts = cluster && catalog.has('hosts') ? (catalog.data?.hosts ?? []).filter((x) => x.cluster === cluster).length : undefined;
  const hostsNote =
    !spread || hosts === undefined || max === undefined
      ? null
      : hosts < max
        ? fieldWarning(t('group.affinityFewHosts', { cluster: cluster!, hosts, max }), 'affinity-hosts')
        : hosts === max
          ? fieldWarning(t('group.affinityNoSpare', { cluster: cluster!, hosts }), 'affinity-hosts')
          : null;

  return (
    <FormSection title={t('group.sectionAffinity')}>
      <FormGroup label={t('group.affinity')} fieldId="group-affinity" role="radiogroup">
        <Radio id="group-affinity-none" name="group-affinity" label={t('group.affinityNone')} description={t('group.affinityNoneHelp')} isChecked={value.kind === 'none'} onChange={() => set({ kind: 'none' })} />
        <Radio
          id="group-affinity-own"
          name="group-affinity"
          label={t('group.affinityOwn')}
          description={t('group.affinityOwnHelp', { name: `asg-${groupName || '…'}` })}
          isChecked={value.kind === 'own'}
          onChange={() => set({ kind: 'own' })}
        />
        <Radio
          id="group-affinity-existing"
          name="group-affinity"
          label={t('group.affinityExisting')}
          description={t('group.affinityExistingHelp')}
          isChecked={value.kind === 'existing'}
          onChange={() => set({ kind: 'existing' })}
        />
      </FormGroup>
      {value.kind === 'own' && (
        <>
          <FormGroup label={t('group.affinityRule')} fieldId="group-affinity-rule" role="radiogroup" isInline>
            <Radio id="group-affinity-spread" name="group-affinity-rule" label={t('group.affinitySpread')} isChecked={value.rule === 'spread'} onChange={() => set({ rule: 'spread' })} />
            <Radio id="group-affinity-together" name="group-affinity-rule" label={t('group.affinityTogether')} isChecked={value.rule === 'together'} onChange={() => set({ rule: 'together' })} />
          </FormGroup>
          <FormGroup fieldId="group-affinity-hard">
            <Checkbox id="group-affinity-hard" label={t('group.affinityHard')} description={`${t('group.affinityHardHelp')}${value.rule === 'spread' ? ` ${t('group.affinityK8s')}` : ''}`} isChecked={value.enforcing} onChange={(_e, v) => set({ enforcing: v })} />
            {hostsNote}
          </FormGroup>
        </>
      )}
      {value.kind === 'existing' && (
        <FormGroup
          label={t('group.affinityGroups')}
          help={chosen.length ? chosen.map((x) => <div key={x.id}>{`${x.name}: ${itemRule(x, t)}`}</div>) : undefined}
          fieldId="group-affinity-groups"
          role="group"
          isRequired
        >
          <CheckList
            id="group-affinity-group"
            items={offered}
            hint={(x) => itemRule(x, t)}
            selected={value.ids}
            onChange={(ids) => set({ ids })}
            available={catalog.isLoading || catalog.has('affinityGroups')}
          />
          {error ? fieldError(error, 'affinity') : hostsNote}
        </FormGroup>
      )}
    </FormSection>
  );
}

/** An affinity group by name, a link to those of its cluster in WebAdmin. */
function AffinityLink({ id, name, clusterId }: { id: string; name?: string | null; clusterId?: string }) {
  const catalog = useCatalog();
  const x = catalog.byId.get(id);
  const shown = name ?? x?.name;
  const cluster = x?.cluster ?? (clusterId ? catalog.byId.get(clusterId)?.name : undefined);
  if (!shown) return <Mono title={id}>{id.slice(0, 8)}</Mono>;
  if (!cluster) return <Mono title={id}>{shown}</Mono>;
  return (
    <ExternalLink to={target.affinityGroups(cluster)} id={id}>
      <Mono>{shown}</Mono>
    </ExternalLink>
  );
}

/** The setting of a group, with the affinity groups the service keeps for it. */
export function GroupAffinityView({ group, kept }: { group: Group; kept: GroupAffinityGroup[] | undefined }) {
  const { t } = useT();
  const catalog = useCatalog();
  const a = group.affinity;
  return (
    <div data-testid="group-affinity">
      {a?.rule ? (
        <div data-testid="group-affinity-rule">{ruleText(a.rule, a.enforcing, t)}</div>
      ) : a?.affinity_group_ids?.length ? (
        a.affinity_group_ids.map((id) => {
          const x = catalog.byId.get(id);
          return (
            <div key={id} data-testid="group-affinity-existing">
              <AffinityLink id={id} /> {x?.rule && <Muted>{ruleText(x.rule, x.enforcing, t)}</Muted>}
            </div>
          );
        })
      ) : (
        <Muted>{t('group.affinityNoneText')}</Muted>
      )}
      {(kept ?? []).map((x) => (
        <div key={`${x.cluster_id}-${x.affinity_group_id}`} data-testid={`group-affinity-${x.current ? 'current' : 'former'}`}>
          {x.affinity_group_id ? <AffinityLink id={x.affinity_group_id} name={x.name} clusterId={x.cluster_id} /> : <Muted>{t('group.affinityPending')}</Muted>}{' '}
          <Muted>{t('group.profileInstances', { n: x.instances ?? 0 })}</Muted>{' '}
          {!x.current && (
            <Tooltip content={t('group.affinityFormerHelp')}>
              <span>
                <Tag color="gold">{t('group.profileFormer')}</Tag>
              </span>
            </Tooltip>
          )}
        </div>
      ))}
    </div>
  );
}

/** The affinity groups the setting of its group put an instance in. */
export function InstanceAffinity({ groupId, ids }: { groupId: string | null | undefined; ids: string[] }) {
  const kept = useGroupAffinityGroups(groupId ?? undefined).data;
  return (
    <span data-testid="instance-affinity">
      {ids.map((id) => {
        const x = kept?.find((k) => k.affinity_group_id === id);
        return (
          <div key={id}>
            <AffinityLink id={id} name={x?.name} clusterId={x?.cluster_id} />
          </div>
        );
      })}
    </span>
  );
}
