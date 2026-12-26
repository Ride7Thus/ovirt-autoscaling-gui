// Terminate instance (DELETE /v2/instances/{vm_id}): this VM instead of one
// the controller would choose. Like AWS TerminateInstanceInAutoScalingGroup:
// with "decrement desired capacity" the group shrinks by this VM, without it
// the group starts a replacement.
import { Alert, Checkbox, FormGroup, Radio } from '@patternfly/react-core';
import { useState } from 'react';
import type { Group, Instance } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation } from '../../app/data';
import { FormModal } from '../../components/Dialogs';
import { useT } from '../../i18n';

export function TerminateDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const inGroup = !!instance.autoscaling_group_id;
  const [drain, setDrain] = useState(inGroup);
  const [decrement, setDecrement] = useState(false);
  const atMin = !!group && group.desired_capacity <= group.min_size;

  const terminate = useApiMutation(
    async () =>
      (
        await api.asg.DELETE('/v2/instances/{vm_id}', {
          params: { path: { vm_id: instance.instance_id }, query: { drain, decrement_desired_capacity: decrement } },
        })
      ).data!,
    { invalidate: [keys.instances, keys.groups], success: () => t('instance.terminating', { name }) },
  );

  return (
    <FormModal id="terminate" title={t('instance.terminateTitle', { name })} isOpen onClose={onClose} onSubmit={() => terminate.mutateAsync(undefined)} submitLabel={t('instance.terminate')} variant="medium">
      <FormGroup label={t('instance.how')} fieldId="terminate-how" role="radiogroup">
        <Radio id="terminate-drain" name="terminate-how" label={t('instance.drain')} description={t('instance.drainHelp')} isChecked={drain} isDisabled={!inGroup} onChange={() => setDrain(true)} />
        <Radio id="terminate-now" name="terminate-how" label={t('instance.now')} description={t('instance.nowHelp')} isChecked={!drain} onChange={() => setDrain(false)} />
      </FormGroup>
      <FormGroup fieldId="terminate-decrement">
        <Checkbox
          id="terminate-decrement"
          label={t('instance.decrement')}
          description={group ? t('instance.decrementHelp', { name: group.name, from: group.desired_capacity, to: group.desired_capacity - 1 }) : t('instance.noGroup')}
          isChecked={decrement}
          isDisabled={!inGroup || atMin}
          onChange={(_e, v) => setDecrement(v)}
        />
      </FormGroup>
      {inGroup && !decrement && <Alert variant="info" isInline isPlain title={t('instance.replacement')} data-testid="terminate-replacement" />}
      {atMin && <Alert variant="warning" isInline isPlain title={t('instance.atMin', { min: group!.min_size })} />}
      {instance.termination_requested && <Alert variant="warning" isInline isPlain title={t('instance.alreadyRequested')} />}
    </FormModal>
  );
}
