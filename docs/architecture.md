# Architecture

```
WebAdmin ──iframe──> /ovirt-autoscaling-ui/ (Apache ProxyPass) ──> BFF 127.0.0.1:8097 (container)
   │ AutoscalingPlugin                                              ├─ static SPA (packages/ui/dist)
   │ postMessage: token                                             ├─ /api/autoscaling/* ─> ovirt-autoscaling 127.0.0.1:8098
   └──────────────────────────────────────────────────────────────  ├─ /api/engine/vms, /templates, /catalog ─> engine /ovirt-engine/api
                                                                    ├─ /api/capabilities (version, build, engine configured)
                                                                    └─ /healthz
```

## Packages

| Path | What |
|---|---|
| `plugin/` | WebAdmin UI plugin: `autoscaling.json` (descriptor) and `autoscaling-resources/plugin.js` (ES5, no build) |
| `packages/shared` | types generated from `contracts/autoscaling-v2.yaml`, API client (openapi-fetch), errors, lifecycle state |
| `packages/bff` | Fastify: serves the SPA, proxies the autoscaling API with the token, joins engine VMs, templates and the catalog of engine objects |
| `packages/mock-backend` | the autoscaling API and a fake engine with the semantics of the real service; validates all traffic against the contract |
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
- Lifecycle state of an instance (`packages/shared/src/lifecycle.ts`), AWS
  names: `Terminating` (status `terminating`), `Failed`, `InService`
  (`provisioned`), else `Pending`.
- Times without a time zone (`created_at` of the service) are read as UTC.

## Contract

`contracts/autoscaling-v2.yaml` is a copy of
`../ovirt-autoscaling/docs/openapi/autoscaling-v2.yaml` (`make contracts-sync`,
`contracts/SOURCE` records the commit). The types of `packages/shared/src/gen`
are generated from it; the mock checks every request and answer against it,
so an e2e test fails on traffic outside the contract, and `make coverage`
requires every operation to be used by e2e (except those listed in
`tests/coverage-check.ts`).
