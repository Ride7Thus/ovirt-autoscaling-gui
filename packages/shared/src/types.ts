// Resource types generated from the OpenAPI contract (contracts/autoscaling-v2.yaml).
// Do not define resource shapes by hand: run `make gen` after the contract changes.
//
// Responses are Readable<> and request bodies Writable<>, as openapi-fetch
// returns and takes them, so that hook results and these aliases agree.
import type { Readable, Writable } from 'openapi-typescript-helpers';
import type { components, paths as AsgPaths } from './gen/autoscaling';

export type { AsgPaths };

type S = components['schemas'];
type R = { [K in keyof S]: Readable<S[K]> };
type W = { [K in keyof S]: Writable<S[K]> };

export type Group = R['Group'];
export type GroupCreate = W['GroupCreate'];
export type GroupUpdate = W['GroupUpdate'];
export type DesiredCapacity = W['DesiredCapacity'];
export type Policy = R['Policy'];
export type PolicyCreate = W['PolicyCreate'];
export type PolicyUpdate = W['PolicyUpdate'];
export type ClusterProfile = R['ClusterProfile'];
export type ClusterProfileCreate = W['ClusterProfileCreate'];
export type ClusterProfileUpdate = W['ClusterProfileUpdate'];
export type Instance = R['Instance'];
export type Info = R['Info'];
export type Token = R['Token'];
export type TokenRequest = W['TokenRequest'];
export type ErrorBody = R['Error'];

export type ScalingMode = NonNullable<Group['scaling_mode']>;
export type MetricName = Policy['metric_name'];
export type ComparisonOperator = Policy['comparison_operator'];

/** A VM as the BFF reports it from the engine REST API (GET /api/engine/vms). */
export interface EngineVm {
  id: string;
  name: string;
  status: string;
  cluster?: string;
  host?: string;
}

/** A template as the BFF reports it from the engine REST API (GET /api/engine/templates). */
export interface EngineTemplate {
  id: string;
  name: string;
  /** "base" for the base version, else the version name or number */
  version?: string;
  cluster?: string;
  cpus?: number;
  memoryMiB?: number;
}

/** GET /api/capabilities of the BFF. */
export interface Capabilities {
  version: string;
  /** commit (with -dirty for uncommitted changes) and UTC date of the image build */
  build: { commit: string; date: string };
  /** the engine API is configured (VM and template names) */
  engine: boolean;
}
