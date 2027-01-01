// Terminate instance (DELETE /v2/instances/{vm_id}): this VM instead of one
// the controller would choose. Like AWS TerminateInstanceInAutoScalingGroup:
// with "decrement desired capacity" the group shrinks by this VM, without it
// the group starts a replacement. Gracefully an instance in service gets the
// termination notice of its group first, then its load balancer members drain
// and the terminating lifecycle hooks run; force deletes the VM at once.
import { Alert } from '@patternfly/react-core';
import { useState } from 'react';
import { lifecycleState, type Group, type Instance } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation } from '../../app/data';
import { FormModal } from '../../components/Dialogs';
import { Checkbox, FormGroup, Radio } from '../../components/Help';
import { useT } from '../../i18n';

export function TerminateDialog({ instance, name, group, onClose }: { instance: Instance; name: string; group?: Group; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const inGroup = !!instance.autoscaling_group_id;
  const [force, setForce] = useState(!inGroup);
  const [decrement, setDecrement] = useState(false);
  const atMin = !!group && group.desired_capacity <= group.min_size;
  const notice = lifecycleState(instance) === 'InService' ? (group?.termination_notice_seconds ?? 0) : 0;

  const terminate = useApiMutation(
    async () =>
      (
        await api.asg.DELETE('/v2/instances/{vm_id}', {
          params: { path: { vm_id: instance.instance_id }, query: { force, decrement_desired_capacity: decrement } },
        })
      ).data!,
    { invalidate: [keys.instances, keys.groups, keys.activities, keys.actions], success: () => t('instance.terminating', { name }) },
  );

  return (
    <FormModal id="terminate" title={t('instance.terminateTitle', { name })} isOpen onClose={onClose} onSubmit={() => terminate.mutateAsync(undefined)} submitLabel={t('instance.terminate')} variant="medium">
      <FormGroup label={t('instance.how')} fieldId="terminate-how" role="radiogroup">
        <Radio
          id="terminate-graceful"
          name="terminate-how"
          label={t('instance.graceful')}
          description={notice ? t('instance.gracefulNoticeHelp', { n: notice }) : t('instance.gracefulHelp')}
          isChecked={!force}
          isDisabled={!inGroup}
          onChange={() => setForce(false)}
        />
        <Radio id="terminate-force" name="terminate-how" label={t('instance.force')} description={t('instance.forceHelp')} isChecked={force} onChange={() => setForce(true)} />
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
      {inGroup && instance.protected_from_scale_in && <Alert variant="info" isInline isPlain title={t('instance.protectedTerminate')} data-testid="terminate-protected" />}
      {atMin && <Alert variant="warning" isInline isPlain title={t('instance.atMin', { min: group!.min_size })} />}
      {instance.termination_requested && <Alert variant="warning" isInline isPlain title={t('instance.alreadyRequested')} />}
    </FormModal>
  );
}
