# Development

Nothing is installed on the host but podman or docker: node, npm, Playwright
and rpmbuild run in containers through `make` (`make help` lists the targets).

```sh
make deps            # dev image (node + Playwright) and npm install into volumes
make contracts-sync  # copy the contract from ../ovirt-autoscaling (BACKEND_SRC=...) and generate types
make dev             # mock + BFF + Vite (HMR) + fake WebAdmin
```

`make dev` serves:

- http://localhost:5173/ — the UI on its own (log in with any user name and
  any password but `wrong`);
- http://localhost:8080/ovirt-engine/webadmin/ — a fake WebAdmin with the real
  plugin: Compute -> Autoscaling (token `dev`).

## Checks

```sh
make typecheck lint test   # TypeScript, ESLint, vitest (shared, mock, BFF)
make e2e                   # Playwright against the mock, compared with screenshots/
make e2e-browsers          # @browsers tests in Firefox and WebKit
make screenshots           # re-take screenshots/ and rebuild screenshots/index.html
make coverage              # every operationId of the contract used by e2e
```

One spec with updated screenshots:

```sh
make run CMD='npm run build && npx playwright test -c tests/e2e/playwright.config.ts --update-snapshots=changed specs/02'
make run CMD='npx tsx tests/e2e/gallery.ts'
```

## Screenshots

`screenshots/<section>/<NN-name>.png` are both the visual baseline of
`make e2e` and the review gallery: open `screenshots/index.html`. After a UI
change run `make screenshots` and look at `git diff --stat screenshots/` and
the changed images before committing.

## Mock backend

`packages/mock-backend` answers like ovirt-autoscaling 2.4: the same 404, 409
and 422 messages, the cooldown of `set-desired-capacity`, profiles in use,
groups being deleted, unique group names, the launch template rules (immutable versions,
`$Default`/`$Latest`, versions in use cannot be removed, engine IDs checked
against the fake engine, init scripts parsed) and the lifecycle (hooks and
their actions, termination notice, detach, protection, notification targets,
group notifications, activities) and load balancing (pools attached to a
group, members, draining with the deregistration delay, set-health,
standby, the instance maintenance policy) and instance refresh (start with
the defaults of the group resolved, one active refresh per group, cancel,
rollback, the launch template of the group locked, the maximum instance
lifetime) and the metadata of an instance (the tree of
`GET /v2/instances/{vm_id}/metadata`, without instance token and cloud-init
part) and the affinity of groups (the affinity groups of the service in the
fake engine, existing ones, the warning about too few hosts) and the load
balancers of groups (network ones are there at once, application ones stay
Creating). Without a
controller a refresh stays where the API leaves it (Pending, Cancelling,
RollbackInProgress); the seed has one in progress on
`web-frontend` (its VM of version 1 to be replaced) and history on
`batch-workers`. The fake ovirt-provider-ovn of
the mock (`/provider/keystone/v2.0/tokens`, `/provider/octavia/...`,
`/provider/neutron/...`) takes the session token as the SSO token; the
group `orders-api` of the seed sits behind `api-pool` with one unhealthy
instance, its replacement and one in standby. Notifications are not sent anywhere: the
session records `[target, event]` in `sent` of its state
(`GET /__mock/sessions/<token>/state`), and a target whose URL or endpoint
contains `unreachable` fails like a host that cannot be reached. The pages of
e2e run on a fixed clock (`NOW` of `tests/e2e/helpers/fixtures.ts`): the
termination notice of the seed then counts down from 1:35; the mock itself
uses real time for what it creates. Each test gets its own session
(`POST /__mock/sessions` with a scenario: `default`, `empty`, `dwh`,
`standby`, `admin-user`, `affinity` with a VM that waits for a host,
`managed` with the groups of other services, or `balancers` with
ovirt-loadbalancing-provider and groups with load balancers of their own);
faults are injected per operation (`asg:<operationId>`,
`engine:listVms`, `engine:listTemplates`, `engine:listClusters`,
`engine:listHosts`, `engine:listInstanceTypes`, `engine:listNetworks`,
`engine:listVnicProfiles`, `engine:listCpuProfiles`,
`engine:listAffinityGroups`, `engine:listAffinityLabels`,
`provider:createToken`, `provider:listLoadBalancers`,
`provider:listListeners`, `provider:listPools`, `provider:listSubnets`,
`provider:listNetworks`) with
`POST /__mock/sessions/<token>/faults`. Use statuses the contract documents
(e.g. 502), otherwise the answer is recorded as a contract violation.
When the service changes, change the mock too.

## Packages

```sh
make image                       # ovirt-autoscaling-ui:<version> and :latest
make image-tar PLATFORM=linux/amd64
make rpm                         # dist/rpmbuild/el9/RPMS, with the -image RPM
make rpm EL=8                    # dist/rpmbuild/el8/RPMS (or EL=10)
```

CI (`.github/workflows`):

| Workflow | What |
|---|---|
| `ci.yml` | checks, the RPMs for el8, el9 and el10 and the image (AlmaLinux 9); for a tag `v<version>` also the GitHub release with the RPMs and `SHA256SUMS` |
| `image.yml` | publishes the image to `ghcr.io/ride7thus/ovirt-autoscaling-ui` (amd64, arm64); not for pull requests |

The image workflow runs on a push of the tag `v<version>` (tags
`<version>`, `<major>.<minor>`, `latest`; the tag must match the version
in `package.json`) and on a push to `master` (tags `master`,
`sha-<commit>`). To publish a release tag again: Actions -> image -> Run
workflow, tag `v<version>` (`gh workflow run image.yml -f tag=v0.5.0`).
Releases: [Maintainers.md](../Maintainers.md).
