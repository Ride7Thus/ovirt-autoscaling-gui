// Display helpers shared by the pages.
import type { ClusterProfile, EngineItem, EngineTemplate, InitKind, InstanceRefresh, LaunchTemplate, LaunchTemplateVersion, RefreshStatus } from '@asg-ui/shared';
import type { T } from '../i18n';

export const DEFAULT_VERSION = '$Default';
export const LATEST_VERSION = '$Latest';

/** Statuses of an instance refresh that has not ended: a group has at most one. */
export const REFRESH_ACTIVE: readonly RefreshStatus[] = ['Pending', 'InProgress', 'Cancelling', 'RollbackInProgress'];
export const isRefreshActive = (r: Pick<InstanceRefresh, 'status'>) => REFRESH_ACTIVE.includes(r.status);

export const DAY = 86400;

/** "30 d", or a duration when the lifetime is not whole days (set via the API). */
export function lifetimeText(seconds: number, t: T): string {
  if (seconds % DAY === 0) return t('common.days', { n: seconds / DAY });
  return t('common.hours', { n: Math.round((seconds / 3600) * 10) / 10 });
}

/** The version number a reference ('$Default', '$Latest' or a number) stands for now. */
export function resolveRef(lt: LaunchTemplate | undefined, ref: string | undefined): number | undefined {
  const r = ref ?? DEFAULT_VERSION;
  if (r === DEFAULT_VERSION) return lt?.default_version;
  if (r === LATEST_VERSION) return lt?.latest_version;
  return Number(r);
}

/** "Default (now 2)", "Latest (now 3)", "Version 1" */
export function refLabel(lt: LaunchTemplate | undefined, ref: string | undefined, t: T): string {
  const r = ref ?? DEFAULT_VERSION;
  if (r === DEFAULT_VERSION) return lt ? t('lt.refDefaultNow', { n: lt.default_version }) : t('lt.refDefault');
  if (r === LATEST_VERSION) return lt ? t('lt.refLatestNow', { n: lt.latest_version }) : t('lt.refLatest');
  return t('lt.versionN', { n: r });
}

/** How the engine initializes a guest of the OS type (launch.init_kind of the service). */
export function initKindOf(os: string | undefined): InitKind {
  const t = (os ?? '').toLowerCase();
  if (t.startsWith('windows')) return 'sysprep';
  if (['rhcos', 'coreos', 'fcos'].some((n) => t.includes(n))) return 'ignition';
  return 'cloud_init';
}

const gib = (mib: number) => +(mib / 1024).toFixed(1);

/**
 * vCPUs and memory a version gives its VMs: the instance type, or cpu / memory_gb
 * over the template: "XLarge · 4 vCPU · 16 GiB", "4 vCPU · 8 GiB".
 */
export function sizeSummary(v: LaunchTemplateVersion, tpl: EngineTemplate | undefined, instanceType: EngineItem | undefined, t: T): string {
  if (v.instance_type_id) {
    const parts = [instanceType?.name ?? v.instance_type_id.slice(0, 8), instanceType?.cpus ? t('common.vcpus', { n: instanceType.cpus }) : '', instanceType?.memoryMiB ? t('common.gib', { n: gib(instanceType.memoryMiB) }) : ''];
    return parts.filter(Boolean).join(' · ');
  }
  const cpus = v.cpu ?? tpl?.cpus;
  const mem = v.memory_gb ?? (tpl?.memoryMiB ? gib(tpl.memoryMiB) : undefined);
  const parts = [cpus ? t('common.vcpus', { n: cpus }) : '', mem ? t('common.gib', { n: mem }) : ''].filter(Boolean);
  if (!parts.length) return t('lt.asTemplate');
  return v.cpu == null && v.memory_gb == null ? `${parts.join(' · ')} (${t('lt.fromTemplate')})` : parts.join(' · ');
}

// undefined: the locale of the browser, whatever the language of WebAdmin is
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * "Dec 20, 2026, 9:31 AM" as the browser writes it, in its time zone. created_at /
 * updated_at of ovirt-autoscaling before 2.1.3 have no time zone: they are read as UTC.
 */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return time.format(d);
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** "Dec 20, 2026" as the browser writes it: for the day something ends. */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : date.format(d);
}

/** A text cut at the ids in it, which are parts of their own. */
export function splitIds(text: string): string[] {
  return text.split(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/).filter(Boolean);
}

/** "64 vCPU · 256 GiB" */
export function profileLabel(p: ClusterProfile, t: T): string {
  return t('profile.label', { cpu: p.cpu_max, ram: p.ram_max });
}

/** "web-template (kernel-6.12)" */
export function templateName(tpl: EngineTemplate): string {
  return tpl.version ? `${tpl.name} (${tpl.version})` : tpl.name;
}

/** "Production · 2 vCPU · 4 GiB" */
export function templateDetails(tpl: EngineTemplate, t: T): string {
  const parts = [tpl.cluster, tpl.cpus ? t('common.vcpus', { n: tpl.cpus }) : '', tpl.memoryMiB ? t('common.gib', { n: +(tpl.memoryMiB / 1024).toFixed(1) }) : ''];
  return parts.filter(Boolean).join(' · ');
}
