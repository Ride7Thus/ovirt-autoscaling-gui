// Fake engine REST API in the engine JSON format: GET /ovirt-engine/api/vms,
// /templates, /clusters, /hosts, /instancetypes, /networks, /vnicprofiles,
// /cpuprofiles, /affinitylabels and /clusters/{id}/affinitygroups. Like the
// engine without ?follow, an object refers to its cluster, host or network
// by id and href only.
import type { EngineKind, Session } from './state';

const API = '/ovirt-engine/api';
const ref = (kind: string, id: string | undefined) => (id ? { id, href: `${API}/${kind}/${id}` } : undefined);

/** The Blank template every engine has: no cluster, never offered for a group. */
export const BLANK_TEMPLATE_ID = '00000000-0000-0000-0000-000000000000';
/** ovirt-provider-ovn as the engine names it */
const PROVIDER_ID = 'b6ff2d6a-0f1c-4d1e-9c55-0a7d3f0e6b21';

// the engine sends numbers as strings
const topology = (cpus: number) => ({ topology: { sockets: String(cpus), cores: '1', threads: '1' } });
const bytes = (mib: number) => String(mib * 1024 * 1024);

export function engineVms(s: Session) {
  return {
    vm: [...s.vms.values()].map((v) => ({
      id: v.id,
      href: `${API}/vms/${v.id}`,
      name: v.name,
      status: v.status,
      cluster: ref('clusters', s.engineId('clusters', v.cluster)),
      ...(v.host ? { host: ref('hosts', s.engineId('hosts', v.host)) } : {}),
    })),
  };
}

export function engineTemplates(s: Session) {
  return {
    template: [
      { id: BLANK_TEMPLATE_ID, href: `${API}/templates/${BLANK_TEMPLATE_ID}`, name: 'Blank', version: { version_number: '1' }, cpu: topology(1), memory: bytes(1024), os: { type: 'other' } },
      ...[...s.templates.values()].map((t) => ({
        id: t.id,
        href: `${API}/templates/${t.id}`,
        name: t.name,
        version: { version_number: String(t.versionNumber), ...(t.versionName ? { version_name: t.versionName } : {}) },
        cluster: ref('clusters', s.engineId('clusters', t.cluster)),
        cpu: topology(t.cpus),
        memory: bytes(t.memoryMiB),
        os: { type: t.os },
      })),
    ],
  };
}

const list = (s: Session, kind: EngineKind) => [...s.engine[kind].values()];

export function engineClusters(s: Session) {
  return { cluster: list(s, 'clusters').map((c) => ({ ...ref('clusters', c.id), name: c.name })) };
}

export function engineHosts(s: Session) {
  return { host: list(s, 'hosts').map((h) => ({ ...ref('hosts', h.id), name: h.name, cluster: ref('clusters', s.engineId('clusters', h.cluster)) })) };
}

export function engineInstanceTypes(s: Session) {
  return { instance_type: list(s, 'instanceTypes').map((x) => ({ ...ref('instancetypes', x.id), name: x.name, cpu: topology(x.cpus ?? 1), memory: bytes(x.memoryMiB ?? 1024) })) };
}

export function engineNetworks(s: Session) {
  // an external network refers to its provider (ovirt-provider-ovn)
  return {
    network: list(s, 'networks').map((x) => ({
      ...ref('networks', x.id),
      name: x.name,
      ...(x.external ? { external_provider: ref('openstacknetworkproviders', PROVIDER_ID) } : {}),
      ...(x.dataCenter ? { data_center: ref('datacenters', s.dataCenters.find((d) => d.name === x.dataCenter)?.id) } : {}),
    })),
  };
}

export function engineDataCenters(s: Session) {
  return { data_center: s.dataCenters.map((d) => ({ ...ref('datacenters', d.id), name: d.name })) };
}

export function engineVnicProfiles(s: Session) {
  return { vnic_profile: list(s, 'vnicProfiles').map((x) => ({ ...ref('vnicprofiles', x.id), name: x.name, network: ref('networks', s.engineId('networks', x.network)) })) };
}

export function engineCpuProfiles(s: Session) {
  return { cpu_profile: list(s, 'cpuProfiles').map((x) => ({ ...ref('cpuprofiles', x.id), name: x.name, cluster: ref('clusters', s.engineId('clusters', x.cluster)) })) };
}

export function engineAffinityLabels(s: Session) {
  return { affinity_label: list(s, 'affinityLabels').map((x) => ({ ...ref('affinitylabels', x.id), name: x.name })) };
}

/** null: no such cluster (the engine answers 404) */
export function engineAffinityGroups(s: Session, clusterId: string) {
  const cluster = s.engine.clusters.get(clusterId);
  if (!cluster) return null;
  return {
    affinity_group: list(s, 'affinityGroups')
      .filter((x) => x.cluster === cluster.name)
      .map((x) => ({
        id: x.id,
        href: `${API}/clusters/${clusterId}/affinitygroups/${x.id}`,
        name: x.name,
        description: s.groupAffinityGroups.filter((r) => r.affinity_group_id === x.id).map((r) => `managed by ovirt-autoscaling, group ${r.group}`)[0],
        cluster: ref('clusters', clusterId),
        // the JSON of the engine has booleans as strings
        vms_rule: { enabled: String(!!x.rule), positive: String(x.rule === 'together'), enforcing: String(!!x.enforcing) },
      })),
  };
}
