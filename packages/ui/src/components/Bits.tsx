import { Label, Tooltip } from '@patternfly/react-core';
import { ArrowCircleDownIcon, ArrowCircleUpIcon, ExclamationCircleIcon, InProgressIcon, QuestionCircleIcon } from '@patternfly/react-icons';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { EngineVm, LifecycleState, ScalingMode } from '@asg-ui/shared';
import { useT } from '../i18n';
import type { MessageKey } from '../i18n/en';

/** oVirt-style up/down status arrow. */
export function UpDown({ up, label }: { up: boolean | null | undefined; label?: string }) {
  const { t } = useT();
  const text = label ?? (up ? t('common.up') : up === false ? t('common.down') : t('common.unknown'));
  const icon = up ? (
    <ArrowCircleUpIcon className="asg-status-up" />
  ) : up === false ? (
    <ArrowCircleDownIcon className="asg-status-down" />
  ) : (
    <QuestionCircleIcon className="asg-status-unknown" />
  );
  return (
    <Tooltip content={text}>
      <span aria-label={text} data-status={up ? 'up' : up === false ? 'down' : 'unknown'}>
        {icon}
      </span>
    </Tooltip>
  );
}

export function NameLink({ to, children, testId }: { to: string; children: ReactNode; testId?: string }) {
  return (
    <Link to={to} onClick={(e) => e.stopPropagation()} data-testid={testId}>
      {children}
    </Link>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className="asg-mono">{children}</span>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <span className="asg-muted">{children}</span>;
}

export function YesNo({ value }: { value: boolean | null | undefined }) {
  const { t } = useT();
  return <>{value ? t('common.yes') : t('common.no')}</>;
}

export function Tag({ children, color = 'grey', icon }: { children: ReactNode; color?: 'grey' | 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'cyan' | 'gold'; icon?: ReactNode }) {
  return (
    <Label isCompact color={color} icon={icon}>
      {children}
    </Label>
  );
}

const LIFECYCLE: Record<LifecycleState, { color: 'green' | 'blue' | 'orange' | 'red'; key: MessageKey }> = {
  InService: { color: 'green', key: 'lifecycle.InService' },
  Pending: { color: 'blue', key: 'lifecycle.Pending' },
  Terminating: { color: 'orange', key: 'lifecycle.Terminating' },
  Failed: { color: 'red', key: 'lifecycle.Failed' },
};

/** Lifecycle state of an instance as a colored label (AWS names, translated). */
export function LifecycleLabel({ state }: { state: LifecycleState }) {
  const { t } = useT();
  const l = LIFECYCLE[state];
  const icon = state === 'Pending' || state === 'Terminating' ? <InProgressIcon /> : state === 'Failed' ? <ExclamationCircleIcon /> : undefined;
  return (
    <span data-lifecycle={state}>
      <Tag color={l.color} icon={icon}>
        {t(l.key)}
      </Tag>
    </span>
  );
}

export function ModeLabel({ mode }: { mode: ScalingMode | undefined }) {
  const { t } = useT();
  return mode === 'manual' ? <Tag>{t('group.modeManual')}</Tag> : <Tag color="blue">{t('group.modeMetrics')}</Tag>;
}

/** VM status from the engine with the up/down arrow. */
export function VmStatus({ vm }: { vm?: EngineVm }) {
  if (!vm) return <Muted>—</Muted>;
  const up = vm.status === 'up' ? true : vm.status === 'down' ? false : null;
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      <UpDown up={up} label={vm.status} /> {vm.status}
    </span>
  );
}

/**
 * Capacity of a group: instances in service of desired_capacity, with a bar
 * over [0, max_size] and a mark at desired.
 */
export function Capacity({ inService, desired, max, testId }: { inService: number; desired: number; max: number; testId?: string }) {
  const { t } = useT();
  const scale = Math.max(max, desired, inService, 1);
  const short = inService < desired;
  return (
    <Tooltip content={t('group.capacityHelp', { n: inService, desired, max })}>
      <span className="asg-capacity" data-testid={testId}>
        <span className="asg-capacity-bar" aria-hidden>
          <span className="asg-capacity-fill" style={{ width: `${(inService / scale) * 100}%`, background: short ? 'var(--ovirt-orange)' : undefined }} />
          <span className="asg-capacity-desired" style={{ left: `calc(${(desired / scale) * 100}% - 1px)` }} />
        </span>
        <span>
          <b>{inService}</b> / {desired}
        </span>
      </span>
    </Tooltip>
  );
}

export function TagChips({ tags }: { tags: Record<string, string> | undefined }) {
  const entries = Object.entries(tags ?? {});
  if (!entries.length) return <Muted>—</Muted>;
  return (
    <span className="asg-tags">
      {entries.map(([k, v]) => (
        <Tag key={k} color="cyan">{`${k}=${v}`}</Tag>
      ))}
    </span>
  );
}
