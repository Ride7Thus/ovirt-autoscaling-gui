// Display helpers shared by the pages.
import type { ClusterProfile, EngineTemplate } from '@asg-ui/shared';
import type { T } from '../i18n';

/**
 * "2026-12-20 09:31" in the browser's time zone. created_at / updated_at of
 * the API come without a time zone (the database clock): they are read as UTC.
 */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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
