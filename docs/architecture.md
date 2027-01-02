# Architecture

```
WebAdmin ──iframe──> /ovirt-autoscaling-ui/ (Apache ProxyPass) ──> BFF 127.0.0.1:8097 (container)
   │ AutoscalingPlugin                                              ├─ static SPA (packages/ui/dist)
   │ postMessage: token                                             ├─ /api/autoscaling/* ─> ovirt-autoscaling 127.0.0.1:8098
   └──────────────────────────────────────────────────────────────  ├─ /api/engine/vms, /templates, /catalog ─> engine /ovirt-engine/api
                                                                    ├─ /api/provider/catalog ─> ovirt-provider-ovn (Keystone v2.0 → Octavia, networking)
                                                                    ├─ /api/capabilities (version, build, engine and provider configured)
                                                                    └─ /healthz
```

## Packages

| Path | What |
|---|---|
| `plugin/` | WebAdmin UI plugin: `autoscaling.json` (descriptor) and `autoscaling-resources/plugin.js` (ES5, no build) |
| `packages/shared` | types generated from `contracts/autoscaling-v2.yaml`, API client (openapi-fetch), errors, lifecycle state |
| `packages/bff` | Fastify: serves the SPA, proxies the autoscaling API with the token, joins engine VMs, templates and the catalog of engine objects, reads the load balancers of ovirt-provider-ovn |
| `packages/mock-backend` | the autoscaling API, a fake engine and a fake ovirt-provider-ovn with the semantics of the real services; validates all traffic against the contract |
| `packages/ui` | React 18 + PatternFly 5 SPA |
| `tests/e2e` | Playwright: fake WebAdmin harness, specs, screenshots |
| `packaging/` | RPM specs, units, Apache config, prepare |

## Token handshake

1. WebAdmin loads `plugin.html` (hidden iframe); `plugin.js` adds
   Compute -> Autoscaling with `addSecondaryMenuPlace('compute', …, {priority: 1000})`.
   WebAdmin inserts the item at that index; past the end it goes last.
2. The UI page (iframe of the place, `?embedded=1&locale=…`) posts
   `autoscaling-ui:ready` to WebAdmin.
3. The plugin answers with `autoscaling-ui:token` (SSO token, locale), only to
   the origin of `uiUrl`.
4. The UI sends the token as `X-Auth-Token`; on a 401 it asks again with
   `autoscaling-ui:token-request`.

## Links out of the UI

A name of a VM, cluster, host, template, network or vNIC profile opens it in
WebAdmin, one of a subnet or security group in the UI of ovirt-provider-ovn
(plain text when `/ovirt-provider-ovn-ui/healthz` does not answer). One of a
load balancer or pool opens it in the UI of ovirt-loadbalancing-provider
(`/ovirt-loadbalancing-ui/`) when that is installed, else in the one of
ovirt-provider-ovn. Embedded, the UI posts `autoscaling-ui:open` with the history token of
the place and, for another UI, its path and the address in it; the plugin opens
the place, waits for the page and sets the address. With Ctrl, Cmd or Shift and
standalone it is an ordinary link (`packages/ui/src/components/External.tsx`).

The address `#/groups/ID` is used by other UIs (ovirt-k8s-service-ui): keep it.

## Standalone

Standalone (no `embedded=1`) the UI shows a login form and calls
`POST /v2/tokens`; the token stays in `sessionStorage` (`asg-ui.token`).

## Data

- One query per collection (`useGroups`, `useInstances`, `useProfiles`, …);
  lists are small, so pages filter and sort on the client. Auto refresh
  every 10 s (switch in the toolbars, `?autorefresh=0` turns it off).
- Instance names come from the engine (`/api/engine/vms`); without the engine
  API the UI builds them like the controller: `<naming_template>-<last 6
  characters of the instance id>`.
- `/api/engine/catalog` gives the launch template dialog its engine objects
  in one answer: clusters, hosts, instance types, vNIC profiles (with the
  network name), CPU profiles, affinity groups of every cluster, affinity
  labels; each sorted by name. Clusters are required; a list the engine
  refuses comes empty and is named in `unavailable`, and the dialog then
  takes IDs typed in. The service checks every ID against the engine anyway.
- A group refers to a launch template version by number, `$Default` or
  `$Latest`; the UI shows `Default (now 2)`. An instance keeps the version it
  was started from and is marked "not current" when the group now resolves
  to another one.
- Lifecycle state of an instance (`packages/shared/src/lifecycle.ts`): the
  `lifecycle_state` of the service, AWS names (`Pending`, `Pending:Wait`,
  `InService`, `InService:TerminationNotice`, `Terminating`,
  `Terminating:Wait`, `Terminating:Proceed`), plus `Failed` for status
  `failed`. Counts group them in phases: an instance under the termination
  notice no longer counts towards the desired capacity, so it is counted as
  terminating. Under the notice the UI counts down to `termination_time`
  from the clock of the browser.
- Terminate is graceful by default (the notice of the group, the drain of
  its load balancer members, the terminating hooks), `force=true` deletes
  the VM right away. The service does not call Kubernetes: a cluster that
  uses a group drains its nodes in a terminating hook. Detach and scale-in
  protection are only offered for instances that are not leaving.
- Lifecycle actions are completed and extended by instance
  (`/v2/instances/{id}/complete-lifecycle-action`,
  `/v2/instances/{id}/record-lifecycle-action-heartbeat`); the token endpoints
  (`/v2/lifecycle-actions/{token}/...`) are for the VM or the receiver of a
  message, and the API never returns tokens.
- The secrets of notification targets are write-only: the UI sends one only
  when it is typed in (`""` removes it) and shows `secret_set`.
- Load balancing. The service registers the instances of a group in the
  attached pools of ovirt-provider-ovn itself; the UI attaches, edits and
  detaches pools (`/v2/groups/{id}/load-balancers`,
  `/v2/load-balancer-attachments/{id}`) and shows the members. The names
  come from `/api/provider/catalog` of the BFF: it changes the SSO token of
  the user for a Keystone v2.0 token of ovirt-provider-ovn (token auth, the
  provider checks the SSO token itself) and reads the load balancers,
  listeners and pools of Octavia (`<endpoint>/v2/lbaas/...`), plus the
  subnets and networks (`<endpoint>/v2.0/...`), with the endpoints of the
  Keystone catalog. Load balancers, listeners and pools are required; a list
  of subnets or networks that cannot be read is named in `unavailable`, and
  the subnet is then typed in as an ID. Without `PROVIDER_KEYSTONE_URL` the
  catalog answers 503, the tab shows the IDs and the attach dialog takes a
  pool ID. The BFF only reads the provider: changes go through the service,
  which checks the pool, the subnet and the NICs of the launch template.
- Load balancer of a group. It is the setting `load_balancer` of the group:
  the UI only PATCHes the group (`null` removes it), and the service makes
  the load balancer, its listeners and pools. `/v2/groups/{id}/load-balancer`
  gives what there is: the current one and former ones being deleted, each
  with its state and error. The pools it attaches are among the attachments of
  the group, where they cannot be edited or detached. Type and address subnet
  are fixed once it exists. Application load balancers are offered when the
  provider lists `envoy` in `<endpoint>/v2/lbaas/providers`
  (`applicationLoadBalancers` of the catalog): then the catalog has the
  certificates too, from `/v1/certificates` of ovirt-loadbalancing-provider.
  A version of it that answers 404 there has no HTTPS: `httpsListeners` is
  false and the dialog offers HTTP only.
  Load balancers with an `operator` are left out of the attach dialog.
- Health. `lifecycle_state` adds `EnteringStandby`, `Standby` (phase
  Standby: it neither serves nor counts) and `Detaching` (counted as
  terminating), while the members drain. `health_status` `Unhealthy` with
  its reason is shown next to the state; the replacement of an unhealthy
  instance carries `replacement_of`, and the instance page links both ways.
  An instance can be set unhealthy or healthy only while it is in service;
  healthy again is refused by the service once the replacement has started.
- Instance refresh. The tab lists `/v2/groups/{id}/instance-refreshes` (the
  newest first) and shows the active refresh, or the one selected in the
  history; cancel and rollback go to `/v2/instance-refreshes/{id}/...`. The
  start dialog proposes the defaults the service would resolve (the instance
  maintenance policy of the group or 90 / 100, the health check grace period
  as warmup) and sends them explicitly; auto rollback needs a desired
  configuration. The service sets the desired configuration on the group at
  the start, so the group dialog disables the launch template while a
  refresh has not ended (the service answers 409 too). Instances with
  `rebalance_recommended_at` (to be replaced by a refresh or by the maximum
  instance lifetime) are marked; the lifetime is edited in whole days.
- Metadata of the instances. The UI only sets `lifecycle_helper` of a
  launch template version (Initialization tab; shown in the version view and
  compare): cloud-init guests then get the lifecycle helper with their
  metadata. `GET /v2/instances/{vm_id}/metadata` is for the hypervisors and
  the VMs themselves, not for the UI (excluded from the contract coverage).
- Times without a time zone (`created_at` of the service) are read as UTC.

## Contract

`contracts/autoscaling-v2.yaml` is a copy of
`../ovirt-autoscaling/docs/openapi/autoscaling-v2.yaml` (`make contracts-sync`,
`contracts/SOURCE` records the commit). The types of `packages/shared/src/gen`
are generated from it; the mock checks every request and answer against it,
so an e2e test fails on traffic outside the contract, and `make coverage`
requires every operation to be used by e2e (except those listed in
`tests/coverage-check.ts`).
