// Set desired capacity (POST /v2/groups/{id}/set-desired-capacity), like AWS
// SetDesiredCapacity: the controller creates or removes instances to match.
import { Alert, NumberInput } from '@patternfly/react-core';
import { useState } from 'react';
import type { Group } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation } from '../../app/data';
import { FormModal } from '../../components/Dialogs';
import { Checkbox, FormGroup } from '../../components/Help';
import { useT } from '../../i18n';
import { fieldError } from './fields';

export function CapacityDialog({ group, inService, onClose }: { group: Group; inService: number; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const [desired, setDesired] = useState(group.desired_capacity);
  const [honorCooldown, setHonorCooldown] = useState(false);
  const outside = desired < group.min_size || desired > group.max_size;

  const save = useApiMutation(
    async () =>
      (
        await api.asg.POST('/v2/groups/{group_id}/set-desired-capacity', {
          params: { path: { group_id: group.id } },
          body: { desired_capacity: desired, honor_cooldown: honorCooldown },
        })
      ).data!,
    { invalidate: [keys.groups], success: (_a, g) => t('group.capacitySet', { name: g.name, n: g.desired_capacity }) },
  );

  const change = desired - group.desired_capacity;
  return (
    <FormModal id="capacity" title={t('group.capacityTitle', { name: group.name })} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={!outside && change !== 0} variant="small">
      <FormGroup label={t('group.desired')} help={t('group.capacityNow', { desired: group.desired_capacity, n: inService, min: group.min_size, max: group.max_size })} fieldId="capacity-desired">
        <NumberInput
          id="capacity-desired"
          value={desired}
          min={group.min_size}
          max={group.max_size}
          onMinus={() => setDesired((d) => Math.max(group.min_size, d - 1))}
          onPlus={() => setDesired((d) => Math.min(group.max_size, d + 1))}
          onChange={(e) => setDesired(Number((e.target as HTMLInputElement).value.replace(/\D/g, '') || 0))}
          inputName="capacity-desired"
          inputAriaLabel={t('group.desired')}
          validated={outside ? 'error' : 'default'}
        />
        {outside && fieldError(t('group.desiredRange', { min: group.min_size, max: group.max_size }), 'desired')}
      </FormGroup>
      <FormGroup fieldId="capacity-cooldown">
        <Checkbox id="capacity-cooldown" label={t('group.honorCooldown')} description={t('group.honorCooldownHelp')} isChecked={honorCooldown} onChange={(_e, v) => setHonorCooldown(v)} />
      </FormGroup>
      {change !== 0 && !outside && (
        <Alert variant="info" isInline isPlain title={t(change > 0 ? 'group.capacityUp' : 'group.capacityDown', { n: Math.abs(change) })} data-testid="capacity-change" />
      )}
      {group.scaling_mode === 'metrics' && <Alert variant="warning" isInline isPlain title={t('group.capacityMetrics')} />}
    </FormModal>
  );
}
