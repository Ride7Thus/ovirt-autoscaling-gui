import { Label, Tooltip } from '@patternfly/react-core';
import {
  AngleDoubleDownIcon,
  AngleDoubleUpIcon,
  ArrowCircleDownIcon,
  ArrowCircleUpIcon,
  BanIcon,
  ClockIcon,
  ExchangeAltIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  HourglassHalfIcon,
  InProgressIcon,
  LockIcon,
  MoonIcon,
  OutlinedClockIcon,
  PauseCircleIcon,
  QuestionCircleIcon,
  RedoIcon,
  SaveIcon,
  UndoIcon,
  UnlinkIcon,
} from '@patternfly/react-icons';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { lifecycleState, TERMINATION_NOTICE, type EngineVm, type Instance, type LifecycleState, type ScalingMode } from '@asg-ui/shared';
import { formatTime } from '../app/format';
import { useT } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { NamedText } from './External';

type StatusTone = 'up' | 'down' | 'warn' | 'busy' | 'unknown';

interface StatusLook {
  icon: ComponentType<{ className?: string }>;
  tone: StatusTone;
  /** the icon is a bare sign: draw it white in a filled circle, like the icons that have one */
  sign?: boolean;
}

function StatusIcon({ status, icon: Icon, tone, sign, label }: StatusLook & { status: string; label: string }) {
  return (
    <Tooltip content={label}>
      <span aria-label={label} data-status={status}>
        {sign ? (
          <span className={`asg-status-${tone} asg-status-circle`}>
            <Icon />
          </span>
        ) : (
          <Icon className={`asg-status-${tone}`} />
        )}
      </span>
    </Tooltip>
  );
}

/** oVirt-style up/down status arrow. */
export function UpDown({ up }: { up: boolean }) {
  const { t } = useT();
  return up ? (
    <StatusIcon status="up" icon={ArrowCircleUpIcon} tone="up" label={t('common.up')} />
  ) : (
    <StatusIcon status="down" icon={ArrowCircleDownIcon} tone="down" label={t('common.down')} />
  );
}

/** An optional connection that is not set up: neither up nor down. */
export function NotConfigured() {
  const { t } = useT();
  return <StatusIcon status="off" icon={BanIcon} tone="unknown" label={t('common.notConfigured')} />;
}

export function NameLink({ to, children, testId }: { to: string; children: ReactNode; testId?: string }) {
  return (
    <Link to={to} onClick={(e) => e.stopPropagation()} data-testid={testId}>
      {children}
    </Link>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="asg-mono" title={title}>
      {children}
    </span>
  );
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

const LIFECYCLE: Record<LifecycleState, { color: 'green' | 'blue' | 'orange' | 'red' | 'gold' | 'grey' | 'purple'; key: MessageKey; help?: MessageKey }> = {
  Pending: { color: 'blue', key: 'lifecycle.Pending' },
  'Pending:Wait': { color: 'blue', key: 'lifecycle.Pending:Wait', help: 'lifecycle.waitHelp' },
  InService: { color: 'green', key: 'lifecycle.InService' },
  'InService:TerminationNotice': { color: 'gold', key: 'lifecycle.InService:TerminationNotice', help: 'lifecycle.noticeHelp' },
  EnteringStandby: { color: 'purple', key: 'lifecycle.EnteringStandby', help: 'lifecycle.enteringStandbyHelp' },
  Standby: { color: 'grey', key: 'lifecycle.Standby', help: 'lifecycle.standbyHelp' },
  Detaching: { color: 'orange', key: 'lifecycle.Detaching', help: 'lifecycle.detachingHelp' },
  Terminating: { color: 'orange', key: 'lifecycle.Terminating' },
  'Terminating:Wait': { color: 'orange', key: 'lifecycle.Terminating:Wait', help: 'lifecycle.waitHelp' },
  'Terminating:Proceed': { color: 'orange', key: 'lifecycle.Terminating:Proceed', help: 'lifecycle.proceedHelp' },
  Failed: { color: 'red', key: 'lifecycle.Failed' },
};

/** Lifecycle state of an instance as a colored label (AWS names, translated). */
export function LifecycleLabel({ state }: { state: LifecycleState }) {
  const { t } = useT();
  const l = LIFECYCLE[state];
  const icon =
    state === 'InService' ? undefined
    : state === 'Failed' ? <ExclamationCircleIcon />
    : state === 'InService:TerminationNotice' ? <OutlinedClockIcon />
    : state === 'Standby' ? <PauseCircleIcon />
    : <InProgressIcon />;
  const label = (
    <span data-lifecycle={state}>
      <Tag color={l.color} icon={icon}>
        {t(l.key)}
      </Tag>
    </span>
  );
  return l.help ? <Tooltip content={t(l.help)}>{label}</Tooltip> : label;
}

/** "1:35" of the seconds left (at least 0). */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds until an ISO time, ticking every second. */
export function useSecondsLeft(iso: string | null | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!iso) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [iso]);
  if (!iso) return null;
  const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(at) ? null : (at - now) / 1000;
}

/** Countdown of the termination notice: "terminates in 1:35", then "terminating now". */
export function TerminationCountdown({ time, testId }: { time: string | null | undefined; testId?: string }) {
  const { t } = useT();
  const left = useSecondsLeft(time);
  if (left == null) return null;
  return (
    <Tooltip content={t('lifecycle.terminationTime', { time: formatTime(time) })}>
      <span className="asg-countdown" data-testid={testId}>
        {left > 0 ? t('lifecycle.terminatesIn', { left: clockText(left) }) : t('lifecycle.terminatesNow')}
      </span>
    </Tooltip>
  );
}

/** Unhealthy, with the reason as tooltip. The group replaces the instance, unless that is suspended (`kept`). */
export function UnhealthyLabel({ reason, kept }: { reason: string | null | undefined; kept?: boolean }) {
  const { t } = useT();
  return (
    <Tooltip content={reason ? <NamedText text={t(kept ? 'health.keptHelp' : 'health.unhealthyHelp', { reason })} plain /> : t(kept ? 'health.keptNoReason' : 'health.unhealthyNoReason')}>
      <span data-testid="instance-unhealthy">
        <Tag color="red" icon={<ExclamationTriangleIcon />}>
          {t('health.Unhealthy')}
        </Tag>
      </span>
    </Tooltip>
  );
}

/** The VM is not started: no host is suitable for it now (the answer of the engine as tooltip). */
export function WaitsForHostLabel({ reason }: { reason: string }) {
  const { t } = useT();
  return (
    <Tooltip content={t('instance.waitsForHostHelp', { reason })}>
      <span data-testid="instance-waits-for-host">
        <Tag color="orange" icon={<OutlinedClockIcon />}>
          {t('instance.waitsForHost')}
        </Tag>
      </span>
    </Tooltip>
  );
}

/** Lifecycle state with the countdown of a termination notice, the health and the scale-in protection. */
export function InstanceState({
  instance,
  kept,
}: {
  instance: Pick<Instance, 'status' | 'provisioned' | 'lifecycle_state' | 'termination_time' | 'protected_from_scale_in' | 'health_status' | 'health_status_reason' | 'placement_reason'>;
  /** the group does not replace unhealthy instances now */
  kept?: boolean;
}) {
  const { t } = useT();
  const state = lifecycleState(instance);
  return (
    <span className="asg-state">
      <LifecycleLabel state={state} />
      {state === TERMINATION_NOTICE && <TerminationCountdown time={instance.termination_time} />}
      {instance.placement_reason && <WaitsForHostLabel reason={instance.placement_reason} />}
      {instance.health_status === 'Unhealthy' && <UnhealthyLabel reason={instance.health_status_reason} kept={kept} />}
      {instance.protected_from_scale_in && (
        <Tooltip content={t('instance.protectedHelp')}>
          <LockIcon className="asg-protected" aria-label={t('instance.protected')} data-testid="instance-protected" />
        </Tooltip>
      )}
    </span>
  );
}

export function ModeLabel({ mode }: { mode: ScalingMode | undefined }) {
  const { t } = useT();
  return mode === 'manual' ? <Tag>{t('group.modeManual')}</Tag> : <Tag color="blue">{t('group.modeMetrics')}</Tag>;
}

/**
 * Icons of the VM statuses of the engine REST API (VmStatus): a white sign in a
 * colored circle. The question mark is only for a status that is not known.
 */
const VM_STATUS: Record<string, StatusLook> = {
  up: { icon: ArrowCircleUpIcon, tone: 'up' },
  down: { icon: ArrowCircleDownIcon, tone: 'down' },
  wait_for_launch: { icon: ClockIcon, tone: 'busy' },
  powering_up: { icon: AngleDoubleUpIcon, tone: 'up', sign: true },
  powering_down: { icon: AngleDoubleDownIcon, tone: 'warn', sign: true },
  reboot_in_progress: { icon: RedoIcon, tone: 'busy', sign: true },
  migrating: { icon: ExchangeAltIcon, tone: 'busy', sign: true },
  image_locked: { icon: HourglassHalfIcon, tone: 'busy', sign: true },
  saving_state: { icon: SaveIcon, tone: 'busy', sign: true },
  restoring_state: { icon: UndoIcon, tone: 'busy', sign: true },
  suspended: { icon: MoonIcon, tone: 'unknown', sign: true },
  paused: { icon: PauseCircleIcon, tone: 'warn' },
  not_responding: { icon: UnlinkIcon, tone: 'down', sign: true },
  image_illegal: { icon: ExclamationCircleIcon, tone: 'down' },
};
const VM_STATUS_UNKNOWN: StatusLook = { icon: QuestionCircleIcon, tone: 'unknown' };

/** VM status from the engine with its icon. */
export function VmStatus({ vm }: { vm?: EngineVm }) {
  if (!vm) return <Muted>—</Muted>;
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      <StatusIcon status={vm.status} label={vm.status} {...(VM_STATUS[vm.status] ?? VM_STATUS_UNKNOWN)} /> {vm.status}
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
