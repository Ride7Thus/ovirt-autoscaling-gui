// Suspended processes of a group (POST /v2/groups/{id}/suspend-processes and resume-processes),
// like AWS SuspendProcesses: unhealthy instances are not replaced (ReplaceUnhealthy), or the
// instances are not checked (HealthCheck).
import { TextInput, Tooltip } from '@patternfly/react-core';
import { PauseCircleIcon } from '@patternfly/react-icons';
import { useState } from 'react';
import type { Group, ProcessName } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation } from '../../app/data';
import { formatTime } from '../../app/format';
import { Muted, Tag } from '../../components/Bits';
import { FormModal } from '../../components/Dialogs';
import { Checkbox, FormGroup } from '../../components/Help';
import { useT } from '../../i18n';

export const PROCESSES: ProcessName[] = ['ReplaceUnhealthy', 'HealthCheck'];
export const REASON_MAX = 255;

export const suspension = (group: Group | undefined, process: ProcessName) => group?.suspended_processes?.find((p) => p.process === process);

/** In the lists: the group has suspended processes (which ones and why as tooltip). */
export function SuspendedLabel({ group }: { group: Group }) {
  const { t } = useT();
  const suspended = group.suspended_processes ?? [];
  if (!suspended.length) return null;
  return (
    <Tooltip
      content={suspended.map((p) => (
        <div key={p.process}>{p.reason ? t('processes.withReason', { process: t(`processes.${p.process}`), reason: p.reason }) : t(`processes.${p.process}`)}</div>
      ))}
    >
      <span data-testid={`suspended-${group.name}`}>
        <Tag color="orange" icon={<PauseCircleIcon />}>
          {t('processes.suspended')}
        </Tag>
      </span>
    </Tooltip>
  );
}

/** On the page of the group: every suspended process, since when and why. */
export function SuspendedProcesses({ group }: { group: Group }) {
  const { t } = useT();
  const suspended = group.suspended_processes ?? [];
  return (
    <span data-testid="group-suspended">
      {suspended.length === 0 && <Muted>{t('processes.none')}</Muted>}
      {suspended.map((p) => (
        <div key={p.process} style={{ overflowWrap: 'anywhere' }}>
          {p.reason ? t('processes.withReason', { process: t(`processes.${p.process}`), reason: p.reason }) : t(`processes.${p.process}`)}{' '}
          <Muted>{t('processes.since', { time: formatTime(p.suspended_at) })}</Muted>
        </div>
      ))}
    </span>
  );
}

/** What is checked is suspended, what is not goes on. */
export function ProcessesDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const before = PROCESSES.filter((p) => suspension(group, p));
  const reasonBefore = group.suspended_processes?.find((p) => p.reason)?.reason ?? '';
  const [chosen, setChosen] = useState<ProcessName[]>(before);
  const [reason, setReason] = useState(reasonBefore);
  // the service keeps the former reason when none is given
  const reasonChanged = !!reason.trim() && reason.trim() !== reasonBefore;
  const suspend = chosen.filter((p) => reasonChanged || !before.includes(p));
  const resume = before.filter((p) => !chosen.includes(p));

  const save = useApiMutation(
    async () => {
      const params = { path: { group_id: group.id } };
      if (suspend.length) await api.asg.POST('/v2/groups/{group_id}/suspend-processes', { params, body: { processes: suspend, reason: reason.trim() || null } });
      if (resume.length) await api.asg.POST('/v2/groups/{group_id}/resume-processes', { params, body: { processes: resume } });
    },
    { invalidate: [keys.groups], success: () => t(chosen.length ? 'processes.saved' : 'processes.resumed', { name: group.name }) },
  );

  return (
    <FormModal id="processes" title={t('processes.title', { name: group.name })} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={suspend.length + resume.length > 0}>
      <FormGroup label={t('processes.suspend')} fieldId="processes-list" role="group">
        {PROCESSES.map((p) => (
          <Checkbox
            key={p}
            id={`process-${p}`}
            label={t(`processes.${p}`)}
            description={t(`processes.${p}Help`)}
            isChecked={chosen.includes(p)}
            onChange={(_e, on) => setChosen((c) => PROCESSES.filter((x) => (x === p ? on : c.includes(x))))}
          />
        ))}
      </FormGroup>
      {chosen.length > 0 && (
        <FormGroup label={t('processes.reason')} help={t('processes.reasonHelp')} fieldId="processes-reason">
          <TextInput id="processes-reason" value={reason} onChange={(_e, v) => setReason(v)} maxLength={REASON_MAX} />
        </FormGroup>
      )}
    </FormModal>
  );
}
