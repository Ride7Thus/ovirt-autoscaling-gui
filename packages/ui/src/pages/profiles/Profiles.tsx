// Cluster profiles: limits of vCPUs and RAM that the VMs of the groups using
// the profile may take together. A profile used by a group cannot be removed
// (409 of the service); the dialog says so before asking.
import { Button, PageSection, TextInput } from '@patternfly/react-core';
import { useMemo, useState } from 'react';
import type { ClusterProfile, Group } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useGroups, useProfiles } from '../../app/data';
import { formatTime, profileLabel } from '../../app/format';
import { Mono, Muted, NameLink } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { FormGroup } from '../../components/Help';
import { PageHeader } from '../../components/PageHeader';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT } from '../../i18n';
import { digits, fieldError, fieldWarning, isInt, Narrow } from '../groups/fields';

export function Profiles() {
  const { t } = useT();
  const api = useApi();
  const profiles = useProfiles();
  const groups = useGroups();
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit' | 'remove'; profile: ClusterProfile } | null>(null);

  const usedBy = useMemo(() => {
    const m = new Map<string, Group[]>();
    for (const g of groups.data ?? []) m.set(g.cluster_configuration_profile_id, [...(m.get(g.cluster_configuration_profile_id) ?? []), g]);
    return m;
  }, [groups.data]);

  const remove = useApiMutation(
    async (p: ClusterProfile) => {
      await api.asg.DELETE('/v2/cluster-profiles/{profile_id}', { params: { path: { profile_id: p.id } } });
    },
    { invalidate: [keys.profiles], success: (p) => t('profile.removed', { name: profileLabel(p, t) }) },
  );

  const columns: Column<ClusterProfile>[] = [
    { key: 'cpu', title: t('profile.cpuMax'), render: (p) => t('common.vcpus', { n: p.cpu_max }), sort: (p) => p.cpu_max, nowrap: true },
    { key: 'ram', title: t('profile.ramMax'), render: (p) => t('common.gib', { n: p.ram_max }), sort: (p) => p.ram_max, nowrap: true },
    {
      key: 'used',
      title: t('profile.usedBy'),
      render: (p) => {
        const gs = usedBy.get(p.id) ?? [];
        return gs.length ? (
          <span className="asg-tags">
            {gs.map((g) => (
              <NameLink key={g.id} to={`/groups/${g.id}`}>
                {g.name}
              </NameLink>
            ))}
          </span>
        ) : (
          <Muted>{t('profile.unused')}</Muted>
        );
      },
      sort: (p) => usedBy.get(p.id)?.length ?? 0,
    },
    { key: 'id', title: t('common.id'), render: (p) => <Mono>{p.id}</Mono>, sort: (p) => p.id },
    { key: 'updated', title: t('common.updatedAt'), render: (p) => formatTime(p.updated_at), sort: (p) => p.updated_at, nowrap: true },
  ];

  return (
    <>
      <PageHeader title={t('nav.profiles')} crumbs={[{ label: t('nav.profiles') }]} />
      <PageSection>
        <ResourceList
          id="profiles"
          rows={profiles.data}
          rowId={(p) => p.id}
          columns={columns}
          isLoading={profiles.isLoading}
          error={profiles.error}
          onRetry={() => profiles.refetch()}
          onRefresh={() => {
            profiles.refetch();
            groups.refetch();
          }}
          searchText={(p) => `${profileLabel(p, t)} ${p.id} ${(usedBy.get(p.id) ?? []).map((g) => g.name).join(' ')}`}
          emptyTitle={t('profile.empty')}
          emptyBody={t('profile.emptyBody')}
          defaultSort={{ key: 'cpu', dir: 'desc' }}
          actions={(sel) => (
            <>
              <Button variant="secondary" onClick={() => setDialog({ kind: 'new' })} data-testid="action-new">
                {t('common.new')}
              </Button>
              <Button variant="secondary" isDisabled={!sel} onClick={() => sel && setDialog({ kind: 'edit', profile: sel })} data-testid="action-edit">
                {t('common.edit')}
              </Button>
              <Button variant="secondary" isDisabled={!sel} onClick={() => sel && setDialog({ kind: 'remove', profile: sel })} data-testid="action-remove">
                {t('common.remove')}
              </Button>
            </>
          )}
        />
      </PageSection>
      {dialog?.kind === 'new' && <ProfileDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <ProfileDialog profile={dialog.profile} usedBy={usedBy.get(dialog.profile.id)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmRemove
          id="remove-profile"
          title={t('profile.removeTitle')}
          isOpen
          onClose={() => setDialog(null)}
          onConfirm={() => remove.mutateAsync(dialog.profile)}
          items={[`${profileLabel(dialog.profile, t)} (${dialog.profile.id})`]}
          blocked={usedBy.get(dialog.profile.id)?.length ? t('profile.inUse', { groups: usedBy.get(dialog.profile.id)!.map((g) => g.name).join(', ') }) : undefined}
        />
      )}
    </>
  );
}

function ProfileDialog({ profile, usedBy, onClose }: { profile?: ClusterProfile; usedBy?: Group[]; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const isNew = !profile;
  const [cpu, setCpu] = useState(profile ? String(profile.cpu_max) : '');
  const [ram, setRam] = useState(profile ? String(profile.ram_max) : '');
  const errors = {
    cpu: !isInt(cpu) || Number(cpu) < 1 ? t('common.positive') : undefined,
    ram: !isInt(ram) || Number(ram) < 1 ? t('common.positive') : undefined,
  };

  const save = useApiMutation(
    async () => {
      const body = { cpu_max: Number(cpu), ram_max: Number(ram) };
      if (isNew) return (await api.asg.POST('/v2/cluster-profiles', { body })).data!;
      return (await api.asg.PATCH('/v2/cluster-profiles/{profile_id}', { params: { path: { profile_id: profile.id } }, body })).data!;
    },
    { invalidate: [keys.profiles], success: (_a, p) => t(isNew ? 'profile.created' : 'profile.updated', { name: profileLabel(p, t) }) },
  );

  return (
    <FormModal id="profile" title={t(isNew ? 'profile.newTitle' : 'profile.editTitle')} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={!errors.cpu && !errors.ram} variant="small">
      <FormGroup label={t('profile.cpuMaxLabel')} fieldId="profile-cpu" isRequired>
        <Narrow>
          <TextInput id="profile-cpu" value={cpu} onChange={(_e, v) => setCpu(digits(v))} validated={cpu && errors.cpu ? 'error' : 'default'} autoFocus />
        </Narrow>
        {cpu && errors.cpu ? fieldError(errors.cpu, 'cpu') : null}
      </FormGroup>
      <FormGroup label={t('profile.ramMaxLabel')} help={t('profile.help')} fieldId="profile-ram" isRequired>
        <Narrow>
          <TextInput id="profile-ram" value={ram} onChange={(_e, v) => setRam(digits(v))} validated={ram && errors.ram ? 'error' : 'default'} />
        </Narrow>
        {ram && errors.ram ? fieldError(errors.ram, 'ram') : null}
      </FormGroup>
      {usedBy?.length ? fieldWarning(t('profile.editUsed', { groups: usedBy.map((g) => g.name).join(', ') })) : null}
    </FormModal>
  );
}
