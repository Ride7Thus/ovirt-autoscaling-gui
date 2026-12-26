// Scaling policies of a group: rules "metric op threshold for N minutes ->
// add / remove M instances". They act in the 'metrics' scaling mode only.
import { Alert, Button, FormGroup, FormSelect, FormSelectOption, Stack, StackItem, TextInput } from '@patternfly/react-core';
import { useState } from 'react';
import type { ComparisonOperator, Group, MetricName, Policy } from '@asg-ui/shared';
import { useApi } from '../../app/auth';
import { keys, useApiMutation, useInfo, usePolicies } from '../../app/data';
import { Tag } from '../../components/Bits';
import { ConfirmRemove, FormModal } from '../../components/Dialogs';
import { ResourceList, type Column } from '../../components/ResourceList';
import { useT, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { digits, fieldError, fieldHelp, isInt, Narrow } from './fields';

const METRICS: MetricName[] = ['cpu', 'ram', 'cpu_requests', 'ram_requests'];
const OPERATORS: ComparisonOperator[] = ['>', '>=', '<', '<='];

export const isScaleOut = (op: ComparisonOperator) => op === '>' || op === '>=';
const isRequestMetric = (m: MetricName) => m === 'cpu_requests' || m === 'ram_requests';

export function metricName(m: MetricName, t: T): string {
  return t(`policy.metric.${m}` as MessageKey);
}

/** "CPU > 75 % for 5 min" */
export function policyCondition(p: Pick<Policy, 'metric_name' | 'comparison_operator' | 'threshold' | 'evaluation_period'>, t: T): string {
  return t('policy.condition', { metric: metricName(p.metric_name, t), op: p.comparison_operator, threshold: p.threshold, period: p.evaluation_period });
}

export function PoliciesTab({ group }: { group: Group }) {
  const { t } = useT();
  const api = useApi();
  const policies = usePolicies(group.id);
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'edit' | 'remove'; policy: Policy } | null>(null);
  const remove = useApiMutation(
    async (p: Policy) => {
      await api.asg.DELETE('/v2/policies/{policy_id}', { params: { path: { policy_id: p.id } } });
    },
    { invalidate: [keys.policies], success: (p) => t('policy.removed', { condition: policyCondition(p, t) }) },
  );

  const columns: Column<Policy>[] = [
    {
      key: 'action',
      title: t('policy.action'),
      render: (p) => (isScaleOut(p.comparison_operator) ? <Tag color="blue">{t('policy.scaleOut', { n: p.adjustment_value })}</Tag> : <Tag color="purple">{t('policy.scaleIn', { n: p.adjustment_value })}</Tag>),
      sort: (p) => (isScaleOut(p.comparison_operator) ? 0 : 1),
      nowrap: true,
    },
    { key: 'metric', title: t('policy.metric'), render: (p) => metricName(p.metric_name, t), sort: (p) => p.metric_name },
    { key: 'op', title: t('policy.operator'), render: (p) => <span className="asg-mono">{p.comparison_operator}</span> },
    { key: 'threshold', title: t('policy.threshold'), render: (p) => `${p.threshold} %`, sort: (p) => p.threshold },
    { key: 'period', title: t('policy.period'), render: (p) => t('common.minutes', { n: p.evaluation_period }), sort: (p) => p.evaluation_period },
  ];

  return (
    <Stack hasGutter>
      {group.scaling_mode === 'manual' && (
        <StackItem>
          <Alert variant="info" isInline title={t('policy.manualMode')} data-testid="policies-manual" />
        </StackItem>
      )}
      <StackItem>
        <ResourceList
          id="policies"
          compact
          rows={policies.data}
          rowId={(p) => p.id}
          columns={columns}
          isLoading={policies.isLoading}
          error={policies.error}
          onRetry={() => policies.refetch()}
          onRefresh={() => policies.refetch()}
          emptyTitle={t('policy.empty')}
          emptyBody={t('policy.emptyBody')}
          defaultSort={{ key: 'action', dir: 'asc' }}
          actions={(sel) => (
            <>
              <Button variant="secondary" isDisabled={group.marked_for_deletion} onClick={() => setDialog({ kind: 'new' })} data-testid="policy-new">
                {t('common.new')}
              </Button>
              <Button variant="secondary" isDisabled={!sel} onClick={() => sel && setDialog({ kind: 'edit', policy: sel })} data-testid="policy-edit">
                {t('common.edit')}
              </Button>
              <Button variant="secondary" isDisabled={!sel} onClick={() => sel && setDialog({ kind: 'remove', policy: sel })} data-testid="policy-remove">
                {t('common.remove')}
              </Button>
            </>
          )}
        />
      </StackItem>
      {dialog?.kind === 'new' && <PolicyDialog group={group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <PolicyDialog group={group} policy={dialog.policy} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmRemove id="remove-policy" title={t('policy.removeTitle')} isOpen onClose={() => setDialog(null)} onConfirm={() => remove.mutateAsync(dialog.policy)} items={[policyCondition(dialog.policy, t)]} />
      )}
    </Stack>
  );
}

function PolicyDialog({ group, policy, onClose }: { group: Group; policy?: Policy; onClose: () => void }) {
  const { t } = useT();
  const api = useApi();
  const info = useInfo();
  const isNew = !policy;
  const [metric, setMetric] = useState<MetricName>(policy?.metric_name ?? 'cpu');
  const [op, setOp] = useState<ComparisonOperator>(policy?.comparison_operator ?? '>');
  const [threshold, setThreshold] = useState(policy ? String(policy.threshold) : '75');
  const [period, setPeriod] = useState(policy ? String(policy.evaluation_period) : '5');
  const [adjust, setAdjust] = useState(policy ? String(policy.adjustment_value) : '1');

  const minPeriod = isRequestMetric(metric) ? 1 : (info.data?.min_evaluation_period ?? 1);
  const thr = Number(threshold);
  const errors = {
    threshold: !/^\d+(\.\d+)?$/.test(threshold) || thr <= 0 || thr > 100 ? t('policy.thresholdRange') : undefined,
    period: !isInt(period) || Number(period) < minPeriod ? t('policy.periodMin', { n: minPeriod }) : undefined,
    adjust: !isInt(adjust) || Number(adjust) < 1 ? t('common.positive') : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);

  const save = useApiMutation(
    async () => {
      const body = { metric_name: metric, comparison_operator: op, threshold: thr, evaluation_period: Number(period), adjustment_value: Number(adjust) };
      if (isNew) return (await api.asg.POST('/v2/groups/{group_id}/policies', { params: { path: { group_id: group.id } }, body })).data!;
      return (await api.asg.PATCH('/v2/policies/{policy_id}', { params: { path: { policy_id: policy.id } }, body })).data!;
    },
    { invalidate: [keys.policies], success: (_a, p) => t(isNew ? 'policy.created' : 'policy.updated', { condition: policyCondition(p, t) }) },
  );

  const n = Number(adjust) || 0;
  return (
    <FormModal id="policy" title={t(isNew ? 'policy.newTitle' : 'policy.editTitle')} isOpen onClose={onClose} onSubmit={() => save.mutateAsync(undefined)} canSubmit={valid}>
      <FormGroup label={t('policy.metric')} fieldId="policy-metric" isRequired>
        <Narrow width={320}>
          <FormSelect id="policy-metric" value={metric} onChange={(_e, v) => setMetric(v as MetricName)}>
            {METRICS.map((m) => (
              <FormSelectOption key={m} value={m} label={metricName(m, t)} />
            ))}
          </FormSelect>
        </Narrow>
        {fieldHelp(t(isRequestMetric(metric) ? 'policy.requestsHelp' : 'policy.usageHelp'))}
      </FormGroup>
      <FormGroup label={t('policy.operator')} fieldId="policy-op" isRequired>
        <Narrow width={320}>
          <FormSelect id="policy-op" value={op} onChange={(_e, v) => setOp(v as ComparisonOperator)}>
            {OPERATORS.map((o) => (
              <FormSelectOption key={o} value={o} label={`${o}  ${t(isScaleOut(o) ? 'policy.opOut' : 'policy.opIn')}`} />
            ))}
          </FormSelect>
        </Narrow>
      </FormGroup>
      <FormGroup label={t('policy.thresholdPct')} fieldId="policy-threshold" isRequired>
        <Narrow>
          <TextInput id="policy-threshold" value={threshold} onChange={(_e, v) => setThreshold(v.replace(/[^\d.]/g, ''))} validated={errors.threshold ? 'error' : 'default'} />
        </Narrow>
        {errors.threshold && fieldError(errors.threshold, 'threshold')}
      </FormGroup>
      <FormGroup label={t('policy.periodLabel')} fieldId="policy-period" isRequired>
        <Narrow>
          <TextInput id="policy-period" value={period} onChange={(_e, v) => setPeriod(digits(v))} validated={errors.period ? 'error' : 'default'} />
        </Narrow>
        {errors.period ? fieldError(errors.period, 'period') : info.data ? fieldHelp(t('policy.periodHelp', { n: info.data.min_evaluation_period, source: info.data.metrics_source })) : null}
      </FormGroup>
      <FormGroup label={t('policy.adjustment')} fieldId="policy-adjust" isRequired>
        <Narrow>
          <TextInput id="policy-adjust" value={adjust} onChange={(_e, v) => setAdjust(digits(v))} validated={errors.adjust ? 'error' : 'default'} />
        </Narrow>
        {errors.adjust && fieldError(errors.adjust, 'adjust')}
      </FormGroup>
      {valid && (
        <Alert
          variant="info"
          isInline
          isPlain
          data-testid="policy-summary"
          title={t('policy.summary', {
            condition: policyCondition({ metric_name: metric, comparison_operator: op, threshold: thr, evaluation_period: Number(period) }, t),
            action: t(isScaleOut(op) ? 'policy.scaleOut' : 'policy.scaleIn', { n }),
          })}
        />
      )}
    </FormModal>
  );
}
