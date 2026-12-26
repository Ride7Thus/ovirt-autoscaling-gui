// Fake engine REST API in the engine JSON format: GET /ovirt-engine/api/vms,
// /templates, /clusters and /hosts. Like the engine without ?follow, a VM or
// a template refers to its cluster and host by id and href only.
import type { Session } from './state';

const API = '/ovirt-engine/api';
const ref = (kind: string, id: string) => ({ id, href: `${API}/${kind}/${id}` });
const clusterId = (name: string) => `cluster-${name.toLowerCase()}`;
const hostId = (name: string) => `host-${name.toLowerCase()}`;

/** The Blank template every engine has: no cluster, never offered for a group. */
export const BLANK_TEMPLATE_ID = '00000000-0000-0000-0000-000000000000';

export function engineVms(s: Session) {
  return {
    vm: [...s.vms.values()].map((v) => ({
      id: v.id,
      href: `${API}/vms/${v.id}`,
      name: v.name,
      status: v.status,
      cluster: ref('clusters', clusterId(v.cluster)),
      ...(v.host ? { host: ref('hosts', hostId(v.host)) } : {}),
    })),
  };
}

export function engineTemplates(s: Session) {
  return {
    template: [
      { id: BLANK_TEMPLATE_ID, href: `${API}/templates/${BLANK_TEMPLATE_ID}`, name: 'Blank', version: { version_number: '1' }, cpu: { topology: { sockets: '1', cores: '1', threads: '1' } }, memory: String(1024 * 1024 * 1024) },
      ...[...s.templates.values()].map((t) => ({
        id: t.id,
        href: `${API}/templates/${t.id}`,
        name: t.name,
        version: { version_number: String(t.versionNumber), ...(t.versionName ? { version_name: t.versionName } : {}) },
        cluster: ref('clusters', clusterId(t.cluster)),
        // the engine sends numbers as strings
        cpu: { topology: { sockets: String(t.cpus), cores: '1', threads: '1' } },
        memory: String(t.memoryMiB * 1024 * 1024),
      })),
    ],
  };
}

export function engineClusters(s: Session) {
  const names = [...new Set([...s.vms.values()].map((v) => v.cluster).concat([...s.templates.values()].map((t) => t.cluster)))].sort();
  return { cluster: names.map((n) => ({ ...ref('clusters', clusterId(n)), name: n })) };
}

export function engineHosts(s: Session) {
  const names = [...new Set([...s.vms.values()].flatMap((v) => (v.host ? [v.host] : [])))].sort();
  return { host: names.map((n) => ({ ...ref('hosts', hostId(n)), name: n })) };
}
