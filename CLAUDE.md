# CLAUDE.md

oVirt WebAdmin UI for ovirt-autoscaling 2.0 (Compute -> Autoscaling). The
plugin (`plugin/`) only adds the menu entry. The UI is a React + PatternFly 5
SPA served by a Fastify BFF in a container on the engine host. The BFF
proxies the autoscaling API (`/v2`) and the engine `/api` (VM and template
names). Details: `docs/development.md`, `docs/architecture.md`,
`docs/install.md`.

## Rules

- Edit and create files only with the Edit/Write tools, so the user sees
  them as diffs in VS Code. Never edit files with python, sed, heredocs or
  `cat >` in Bash. Bash is for builds, tests, git and reading.
- Nothing is installed on the host: every command runs in containers
  through `make`. Use `make run CMD='...'`: single quotes outside, double
  quotes inside, and no `$var` (make expands it).
- `../ovirt-autoscaling` is the backend. Its OpenAPI contract
  (`docs/openapi/autoscaling-v2.yaml`) is the source of truth: types come
  only from the generated `packages/shared/src/gen` (via
  `packages/shared/src/types.ts`). After the backend changes:
  `make contracts-sync`.
- Commit or push only when asked.

## Versions

The version lives in `package.json` (RPMs, image tag and the dashboard take
it from there).

- `0.X.Y` -> `0.X.(Y+1)`: fixes and minor changes.
- `0.X.Y` -> `0.(X+1).0`: new functionality (new screens of the backend stages).

## Checks

```sh
make typecheck lint test        # TypeScript, ESLint, vitest
make e2e                        # Playwright against the mock backend, compared with screenshots/
make e2e-browsers               # @browsers tests in Firefox and WebKit
make screenshots                # re-take screenshots/ and rebuild screenshots/index.html
make coverage                   # every operationId of the contract used by e2e
make rpm EL=9                   # RPMs for el8, el9 or el10 in an AlmaLinux container
```

## Tests and screenshots

- Every UI feature gets a Playwright test in `tests/e2e/specs/NN-<section>.spec.ts`
  and screenshots via `shot(page, '<section>', '<NN-name>')`, stored in
  `screenshots/<section>/`: the visual baseline and the user's review
  gallery. Look at new or changed screenshots before reporting.
- The mock (`packages/mock-backend`) behaves like the real service. It
  validates every request and response against `contracts/`, so a test fails
  on traffic outside the contract. When the service changes, change the mock.
- Test hooks: `?noanim=1&autorefresh=0`. Fields are addressed by `#id`;
  `selectRow` leaves an already selected row selected. It matches text
  anywhere in the row (`orders-api` launches the template `legacy-api`):
  use `/^name/` when a name can appear in another row.
- New groups or instances in the seed change counts and screenshots of the
  earlier specs; add them with their own id sequence (`uuid3()`, `uuid4()`
  for instance refreshes; a new stage gets the next one) and fixed times so
  the ids of the rest stay as they were.
- `web-frontend` of the seed has an instance refresh in progress, so its
  launch template cannot change (409): tests that edit the launch template of
  a group use another group.
- Pages run on a fixed clock (`NOW` in `tests/e2e/helpers/fixtures.ts`), so
  countdowns and screenshots are stable; the mock uses real time.

## Packaging

- One spec, two noarch packages that conflict with each other, both with the
  plugin, Apache config and unit `ovirt-autoscaling-ui`:
  `ovirt-autoscaling-ui-plugin-podman` (quadlet file) and
  `ovirt-autoscaling-ui-plugin-docker` (systemd unit running `docker run`).
- `ovirt-autoscaling-ui-image` (arch): image tarball, loaded into podman or docker.
- RPMs are built for el8, el9 and el10; the image on AlmaLinux 9 only, so there
  is one `-image` RPM without the dist tag.
- Ports: BFF 127.0.0.1:8097, the backend API 127.0.0.1:8098.

## UI conventions

- WebAdmin look: compact tables (`ResourceList`), list -> details with
  sub-tabs in the URL, New/Edit/Remove toolbar, oVirt-style dialogs.
- Every user-visible text goes through `useT()` with keys in
  `packages/ui/src/i18n/en.ts`, plus a Russian translation in `ru.ts`
  (a `Partial`: typecheck does not catch a missing key, compare the keys).
- What has an `operator` (another service made it) is read only: every button
  that changes a group, launch template, target or instance is disabled with
  `isManaged()` of `app/managed.tsx`, lists hide it (`managed` of
  `ResourceList`), selects offer only `usable()` ones.
- Instance states use the AWS names (InService, Pending, Terminating,
  Standby, Failed, ...), untranslated.
