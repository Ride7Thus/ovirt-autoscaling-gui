// Launch templates of the API v2 as ovirt_autoscaling/api/app.py, db/crud.py
// and launch.py handle them: versions are never changed (a change is a new
// version, which becomes $Latest), a new version is checked against the
// (fake) engine: the objects it names exist, disks only grow, custom_script
// is what the OS of the template reads, sysprep VM names fit 15 characters.
import { parse as parseYaml } from 'yaml';
import type { Group, InitKind, LaunchTemplate, LaunchTemplateData, LaunchTemplateVersion } from '@asg-ui/shared';
import type { Handler } from './autoscaling';
import { managedFilter } from './managed';
import { HttpError, notFound, type EngineKind, type Session } from './state';

export const DEFAULT_VERSION = '$Default';
export const LATEST_VERSION = '$Latest';

/** The fields of a version, as LaunchTemplateData has them, with their defaults. */
const DATA_DEFAULTS: Required<LaunchTemplateData> = {
  description: null,
  template_id: '',
  cluster_id: null,
  cpu: null,
  memory_gb: null,
  instance_type_id: null,
  cpu_profile_id: null,
  disk_size_gb: null,
  vnic_profiles: [],
  placement: null,
  custom_properties: [],
  initialization: null,
  tags: {},
  lifecycle_helper: true,
};

const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[^\s{}]+)?)\s*\}\}/g;
const PLACEHOLDERS = ['vm_name', 'vm_id', 'group', 'instance_token', 'api_url'];
/** What the placeholders are filled in with to check that a script parses. */
const SAMPLE: Record<string, string> = {
  vm_name: 'vm-abc123',
  vm_id: '00000000-0000-0000-0000-000000000000',
  group: 'group',
  instance_token: 'sample-instance-token',
  api_url: 'https://engine.example.com/ovirt-autoscaling-api',
};
const SYSPREP_NAME_MAX = 15;
const NAME_SUFFIX_LENGTH = 7;

const unprocessable = (msg: string) => new HttpError(422, msg);

/** A pydantic model_validator error: 422 with a list, like FastAPI. */
function valueError(msg: string): HttpError {
  return Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body'], msg: `Value error, ${msg}`, type: 'value_error' }] });
}

export function initKind(os: string): InitKind {
  const t = os.toLowerCase();
  if (t.startsWith('windows')) return 'sysprep';
  if (['rhcos', 'coreos', 'fcos'].some((n) => t.includes(n))) return 'ignition';
  return 'cloud_init';
}

function checkCustomScript(kind: InitKind, script: string) {
  const names = [...script.matchAll(PLACEHOLDER)].map((m) => m[1]);
  const unknown = [...new Set(names.filter((p) => !PLACEHOLDERS.includes(p) && !p.startsWith('tags.')))].sort();
  if (unknown.length) throw unprocessable(`custom_script: unknown placeholder(s) ${unknown.join(', ')}; known: ${PLACEHOLDERS.join(', ')}, tags.<key>`);
  const sample = script.replace(PLACEHOLDER, (_m, p: string) => SAMPLE[p] ?? 'tag');
  if (kind === 'cloud_init') {
    let loaded: unknown;
    try {
      loaded = parseYaml(sample);
    } catch (e) {
      throw unprocessable(`custom_script is not valid YAML (cloud-config): ${(e as Error).message.split('\n')[0]}`);
    }
    if (loaded != null && (typeof loaded !== 'object' || Array.isArray(loaded))) throw unprocessable('custom_script must be cloud-config: a YAML mapping');
  } else if (kind === 'ignition') {
    let loaded: any;
    try {
      loaded = JSON.parse(sample);
    } catch (e) {
      throw unprocessable(`custom_script is not valid JSON (ignition config): ${(e as Error).message}`);
    }
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) throw unprocessable('custom_script must be an ignition config: a JSON object');
    if ((loaded.storage?.files ?? []).some((f: any) => f?.path === '/etc/hostname')) {
      throw unprocessable('custom_script must not write /etc/hostname: the engine writes the VM name there');
    }
  } else if (!/^\s*<[^>]+>[\s\S]*<\/[^>]+>\s*$/.test(sample)) {
    throw unprocessable('custom_script is not valid XML (sysprep answer file): syntax error: line 1, column 0');
  }
}

export function checkNamingTemplate(kind: InitKind | null | undefined, naming: string) {
  if (kind === 'sysprep' && naming.length + NAME_SUFFIX_LENGTH > SYSPREP_NAME_MAX) {
    throw unprocessable(
      `The launch template version uses sysprep: VM names are Windows computer names of at most ${SYSPREP_NAME_MAX} characters, ` +
        `so naming_template may have at most ${SYSPREP_NAME_MAX - NAME_SUFFIX_LENGTH} ('${naming}' has ${naming.length})`,
    );
  }
}

/** pydantic LaunchTemplateData: defaults and the model validator. */
function versionData(given: Partial<LaunchTemplateData>): Required<LaunchTemplateData> {
  if (!given.template_id) {
    throw Object.assign(new HttpError(422, ''), { detail: [{ loc: ['body', 'template_id'], msg: 'Field required', type: 'missing' }] });
  }
  const data = { ...DATA_DEFAULTS, ...given } as Required<LaunchTemplateData>;
  if (data.instance_type_id && (data.cpu || data.memory_gb)) throw valueError('cpu / memory_gb cannot be set together with instance_type_id');
  const nics = data.vnic_profiles.map((a) => a.nic);
  if (new Set(nics).size !== nics.length) throw valueError('vnic_profiles: every NIC may be given once');
  for (const nic of data.initialization?.nic_configurations ?? []) {
    if (nic.boot_protocol === 'static' && (!nic.address || !nic.netmask)) throw valueError(`NIC ${nic.name}: a static configuration needs address and netmask`);
  }
  return data;
}

/** launch.check_version against the fake engine: the init kind (null without any initialization) and warnings. */
function checkVersion(s: Session, data: Required<LaunchTemplateData>): { kind: InitKind | null; warnings: string[] } {
  const missing: string[] = [];
  const check = (what: string, kind: EngineKind | 'templates', id: string | null | undefined) => {
    if (!id) return;
    const known = kind === 'templates' ? s.templates.has(id) : s.engine[kind].has(id);
    if (!known) missing.push(`${what} ${id}`);
  };
  check('template', 'templates', data.template_id);
  check('cluster', 'clusters', data.cluster_id);
  check('instance type', 'instanceTypes', data.instance_type_id);
  check('CPU profile', 'cpuProfiles', data.cpu_profile_id);
  for (const a of data.vnic_profiles) check('vNIC profile', 'vnicProfiles', a.vnic_profile_id);
  for (const id of data.placement?.host_ids ?? []) check('host', 'hosts', id);
  for (const id of data.placement?.affinity_label_ids ?? []) check('affinity label', 'affinityLabels', id);
  if (missing.length) throw unprocessable(`Not found in the engine: ${missing.join(', ')}`);

  const tpl = s.templates.get(data.template_id)!;
  if (data.disk_size_gb && data.disk_size_gb < tpl.diskGb) {
    throw unprocessable(`disk_size_gb ${data.disk_size_gb} is smaller than the boot disk of the template (${tpl.diskGb} GiB): disks only grow`);
  }
  const init = data.initialization;
  if (!tpl.init && !init) return { kind: null, warnings: [] };
  const kind = initKind(tpl.os);
  const script = init?.custom_script ?? tpl.init?.custom_script;
  if (script) checkCustomScript(kind, script);
  const warnings = (init?.nic_configurations ?? [])
    .filter((n) => n.boot_protocol === 'static')
    .map((n) => `NIC ${n.name} has the static address ${n.address}: every VM launched from this version gets it, so only a group of one VM can use it`);
  return { kind, warnings };
}

function template(s: Session, id: string): LaunchTemplate {
  const t = s.launchTemplates.get(id);
  if (!t) throw notFound('Launch template');
  return t;
}

function versions(s: Session, id: string): Map<number, LaunchTemplateVersion> {
  return s.launchVersions.get(id)!;
}

/** crud.version_number: the number a reference ('$Default', '$Latest' or a number) stands for. */
export function versionNumber(t: LaunchTemplate, ref: string): number {
  if (ref === DEFAULT_VERSION) return t.default_version;
  if (ref === LATEST_VERSION) return t.latest_version;
  return Number(ref);
}

/** The version a group launches; undefined when the template or the version does not exist. */
export function resolveVersion(s: Session, templateId: string, ref: string): LaunchTemplateVersion | undefined {
  const t = s.launchTemplates.get(templateId);
  return t ? s.launchVersions.get(templateId)?.get(versionNumber(t, ref)) : undefined;
}

/** api.check_launch: a group launches an existing version that can name its VMs. */
export function checkLaunch(s: Session, templateId: string, ref: string, naming: string) {
  const t = s.launchTemplates.get(templateId);
  if (!t) throw unprocessable(`Launch template ${templateId} does not exist`);
  const v = s.launchVersions.get(templateId)?.get(versionNumber(t, ref));
  if (!v) throw unprocessable(`Launch template ${t.name} has no version ${ref}`);
  checkNamingTemplate(v.init_kind, naming);
}

const groupsUsing = (s: Session, id: string): Group[] => [...s.groups.values()].filter((g) => g.launch_template_id === id);
const names = (groups: Group[]) => groups.map((g) => g.name).sort().join(', ');

/** api.check_group_names: groups that launch a sysprep version from now on can name its VMs. */
function checkGroupNames(s: Session, id: string, kind: InitKind | null, ref: string) {
  for (const g of groupsUsing(s, id)) {
    if ((g.launch_template_version ?? DEFAULT_VERSION) !== ref) continue;
    try {
      checkNamingTemplate(kind, g.naming_template);
    } catch (e) {
      throw unprocessable(`Group ${g.name}: ${(e as Error).message}`);
    }
  }
}

function nameFree(s: Session, name: string, own?: string) {
  for (const t of s.launchTemplates.values()) if (t.name === name && t.id !== own) throw new HttpError(409, `A launch template named ${name} exists`);
}

/** Adds a version (the next number) to a launch template, as crud.create_launch_template_version. */
export function addVersion(s: Session, t: LaunchTemplate, data: Required<LaunchTemplateData>, kind: InitKind | null, at: string): LaunchTemplateVersion {
  const number = t.latest_version + 1;
  const v: LaunchTemplateVersion = { ...structuredClone(data), id: s.uuid2(), launch_template_id: t.id, version_number: number, init_kind: kind, created_at: at };
  versions(s, t.id).set(number, v);
  t.latest_version = number;
  t.updated_at = at;
  return v;
}

/** A launch template with its version 1 (seed and create_launch_template). */
export function addLaunchTemplate(s: Session, name: string, description: string | null, data: Partial<LaunchTemplateData>, at: string): LaunchTemplate {
  const full = versionData(data);
  const tpl = s.templates.get(full.template_id);
  const kind = tpl && (tpl.init || full.initialization) ? initKind(tpl.os) : null;
  const t: LaunchTemplate = { id: s.uuid2(), name, description, default_version: 1, latest_version: 0, created_at: at, updated_at: at };
  s.launchTemplates.set(t.id, t);
  s.launchVersions.set(t.id, new Map());
  addVersion(s, t, full, kind, at);
  return t;
}

const ok = (body: unknown, status = 200) => ({ status, body });

export const launchHandlers: Record<string, Handler> = {
  list_launch_templates: (s, r) => ok([...s.launchTemplates.values()].filter(managedFilter(r.query, (t) => t))),
  create_launch_template: (s, r) => {
    const b = r.body;
    const data = versionData(b.version);
    checkVersion(s, data);
    nameFree(s, b.name);
    return ok(Object.assign(addLaunchTemplate(s, b.name, b.description ?? null, data, s.now()), { operator: b.operator ?? null }), 201);
  },
  get_launch_template: (s, r) => ok(template(s, r.params.launch_template_id)),
  update_launch_template: (s, r) => {
    const t = template(s, r.params.launch_template_id);
    const b = r.body as Partial<Pick<LaunchTemplate, 'name' | 'description' | 'default_version' | 'operator'>>;
    if (b.default_version != null) {
      const v = versions(s, t.id).get(b.default_version);
      if (!v) throw unprocessable(`Version ${b.default_version} does not exist`);
      checkGroupNames(s, t.id, v.init_kind ?? null, DEFAULT_VERSION);
    }
    if (b.name != null) nameFree(s, b.name, t.id);
    if (b.name != null) t.name = b.name;
    if ('description' in b) t.description = b.description ?? null;
    if (b.default_version != null) t.default_version = b.default_version;
    if ('operator' in b) t.operator = b.operator;
    t.updated_at = s.now();
    return ok(t);
  },
  delete_launch_template: (s, r) => {
    const t = template(s, r.params.launch_template_id);
    const users = groupsUsing(s, t.id);
    if (users.length) throw new HttpError(409, `The launch template is used by autoscaling group(s): ${names(users)}`);
    s.launchTemplates.delete(t.id);
    s.launchVersions.delete(t.id);
    return { status: 204 };
  },

  list_launch_template_versions: (s, r) => {
    const t = template(s, r.params.launch_template_id);
    return ok([...versions(s, t.id).values()].sort((a, b) => b.version_number - a.version_number));
  },
  create_launch_template_version: (s, r) => {
    const t = template(s, r.params.launch_template_id);
    const { source_version, ...given } = r.body as Partial<LaunchTemplateData> & { source_version?: number | null };
    let merged: Partial<LaunchTemplateData> = given;
    if (source_version != null) {
      const base = versions(s, t.id).get(source_version);
      if (!base) throw unprocessable(`Version ${source_version} does not exist`);
      const baseData = Object.fromEntries(Object.keys(DATA_DEFAULTS).map((k) => [k, structuredClone(base[k as keyof LaunchTemplateData])]));
      merged = { ...baseData, ...given };
    }
    const data = versionData(merged);
    const { kind, warnings } = checkVersion(s, data);
    checkGroupNames(s, t.id, kind, LATEST_VERSION);
    const v = addVersion(s, t, data, kind, s.now());
    return ok({ ...v, warnings }, 201);
  },
  get_launch_template_version: (s, r) => {
    const v = resolveVersion(s, r.params.launch_template_id, r.params.version);
    if (!v) throw notFound('Launch template version');
    return ok(v);
  },
  delete_launch_template_version: (s, r) => {
    const t = s.launchTemplates.get(r.params.launch_template_id);
    const n = Number(r.params.version);
    const v = t ? versions(s, t.id).get(n) : undefined;
    if (!t || !v) throw notFound('Launch template version');
    let reason: string | undefined;
    if (n === t.default_version) reason = 'The default version cannot be deleted: make another version the default first';
    else if (n === t.latest_version) reason = 'The latest version cannot be deleted';
    else {
      const users = groupsUsing(s, t.id).filter((g) => g.launch_template_version === String(n));
      if (users.length) reason = `Version ${n} is launched by autoscaling group(s): ${names(users)}`;
      else if ([...s.instances.values()].some((i) => i.launch_template_id === t.id && i.launch_template_version === n)) reason = `Instances were created with version ${n}`;
    }
    if (reason) throw new HttpError(409, reason);
    versions(s, t.id).delete(n);
    return { status: 204 };
  },
};
