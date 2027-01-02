# Installation on the engine host

Requirements: oVirt Engine 4.5 on EL8, EL9 or EL10 (CentOS Stream, AlmaLinux,
Rocky), podman 4.4 or newer **or** docker (20.10 or newer), and ovirt-autoscaling
2.4 installed and set up on the same host (`ovirt-autoscaling` or its
`-podman`/`-docker` packages, `ovirt-autoscaling-setup db` and `sso`).

## Packages

| Package | Content |
|---|---|
| `ovirt-autoscaling-ui-plugin-podman` (noarch) | for hosts with **podman**: WebAdmin UI plugin `AutoscalingPlugin` (Compute -> Autoscaling), Apache config, quadlet unit `ovirt-autoscaling-ui`, `/etc/ovirt-autoscaling-ui/ui.env` |
| `ovirt-autoscaling-ui-plugin-docker` (noarch) | for hosts with **docker**: the same, with a systemd unit `ovirt-autoscaling-ui` that runs `docker run` |
| `ovirt-autoscaling-ui-image` (x86_64, aarch64) | optional: the container image, loaded into podman or docker |

The `-podman` and `-docker` packages conflict with each other; install the
one for the container engine of the host. They are built for el8, el9 and el10:
take the files with the `.el` of the host (the examples are for el9). The
`-image` package is the same for all of them.

```sh
dnf install ./ovirt-autoscaling-ui-plugin-podman-<version>-1.el9.noarch.rpm
# or, on a docker host:
dnf install ./ovirt-autoscaling-ui-plugin-docker-<version>-1.el9.noarch.rpm
# switching: dnf swap ovirt-autoscaling-ui-plugin-podman ./ovirt-autoscaling-ui-plugin-docker-<version>-1.el9.noarch.rpm
# the image: from the RPM ...
dnf install ./ovirt-autoscaling-ui-image-<version>-1.x86_64.rpm
# ... or built or pulled by hand, see "The image" below
```

Then reload WebAdmin: **Compute -> Autoscaling**, the last item of the menu.

### The old plugin (1.x)

The read-only dashboard of 1.x was copied by hand (`scripts/install.sh`) as
the plugin `autoscaling-plugin`. Remove its descriptor, otherwise WebAdmin
loads both plugins, and the files of 1.x that the package does not own:

```sh
rm -f /usr/share/ovirt-engine/ui-plugins/autoscaling-plugin.json
cd /usr/share/ovirt-engine/ui-plugins/autoscaling-resources && rm -rf autoscaling-tab.html css js
```

The package installs `autoscaling.json` and its own `plugin.html` and
`plugin.js` into the same `autoscaling-resources/` directory.

## What the packages set up

```
Browser ──https──> Apache (engine) ──/ovirt-autoscaling-ui/──> 127.0.0.1:8097
                                                                container ovirt-autoscaling-ui
                                                                ├─> ovirt-autoscaling API 127.0.0.1:8098 (/v2)
                                                                └─> engine /ovirt-engine/api (VM and template names)
```

- `/usr/share/ovirt-engine/ui-plugins/autoscaling.json` and
  `autoscaling-resources/`: the UI plugin. `config.menuContainerId` in
  `autoscaling.json` is the WebAdmin primary menu (`compute`);
  `config.menuPriority` (1000) is the index of the item in that menu: an
  index past the end puts it last. `config.uiUrl` is the page.
- `/etc/httpd/conf.d/z-ovirt-autoscaling-ui.conf`: `ProxyPass` of
  `/ovirt-autoscaling-ui/` to `127.0.0.1:8097`, frames allowed for the same
  origin only. SELinux: port 8097 gets the `http_port_t` type.
- The unit `ovirt-autoscaling-ui.service` (started on boot): host network,
  BFF on `127.0.0.1:8097`, read-only root, no capabilities, user 1001
  (`/usr/libexec/ovirt-autoscaling-ui/engine` prints the engine):
  - `-podman`: systemd generates the unit from the quadlet file
    `/etc/containers/systemd/ovirt-autoscaling-ui.container`.
  - `-docker`: `/usr/lib/systemd/system/ovirt-autoscaling-ui.service` runs
    `docker run`; the package enables it.
- `ovirt-autoscaling-ui-prepare.service` (`/usr/libexec/ovirt-autoscaling-ui/prepare`,
  run before every start of the container) writes
  `/run/ovirt-autoscaling-ui/auto.env`:
  - `AUTOSCALING_URL`: `[API] host` and `port` of
    `/etc/ovirt-autoscaling/ovirt-autoscaling.conf` and `conf.d/*.conf`
    (default `http://127.0.0.1:8098`);
  - `ENGINE_URL`: `https://<ENGINE_FQDN>/ovirt-engine` from
    `/etc/ovirt-engine/engine.conf.d`;
  - `PROVIDER_KEYSTONE_URL`: `[LOAD_BALANCING] keystone-url` of
    ovirt-autoscaling, when it is set. Otherwise the BFF uses
    `https://<host of ENGINE_URL>:35357/v2.0`, the Keystone of
    ovirt-provider-ovn on the engine host;

  and copies the engine CA (`/etc/pki/ovirt-engine/ca.pem`).
- `/etc/ovirt-autoscaling-ui/ui.env`: overrides of those values.

## Authentication

The UI uses the SSO token of the WebAdmin session (handed over by the UI
plugin) as `X-Auth-Token`. The autoscaling service checks it with its auth
plugin (`[AUTH] auth-plugin` of ovirt-autoscaling, by default the SuperUser
role). The BFF reads VM and template names from the engine API with the same
token, and the names of load balancers, listeners, pools and subnets from
ovirt-provider-ovn: its Keystone v2.0 exchanges the SSO token for a provider
token (`PROVIDER_KEYSTONE_URL`; set it empty in `ui.env` to turn this off,
the UI then shows IDs). The CA of the engine is used for both. Opened on its
own (`https://<engine>/ovirt-autoscaling-ui/`), the UI asks for a user name
and password and gets a token from `POST /v2/tokens`.

## The image

The units use a local image named `ovirt-autoscaling-ui:<version>` (the
version of the RPM), without a registry, and never pull it. Provide it in one
of these ways:

```sh
# the -image RPM (podman load / docker load)
dnf install ./ovirt-autoscaling-ui-image-<version>-1.x86_64.rpm
# built on the host from the sources (tags :<version> and :latest)
make image ENGINE=podman            # or ENGINE=docker
# pulled from GitHub Container Registry and tagged with the local name
podman pull ghcr.io/ride7thus/ovirt-autoscaling-ui:<version>
podman tag ghcr.io/ride7thus/ovirt-autoscaling-ui:<version> ovirt-autoscaling-ui:<version>
# (docker: the same with docker pull / docker tag)
```

Images in `ghcr.io/ride7thus/ovirt-autoscaling-ui` (linux/amd64 and
linux/arm64):

| Tag | Image |
|---|---|
| `<version>`, for example `0.5.0` | the release `v<version>` |
| `<major>.<minor>`, for example `0.5` | the latest release of that line |
| `latest` | the latest release |
| `master`, `sha-<commit>` | the current `master`, not a release |

## Updating the UI

Provide the new image (as above), then point the unit at it if the tag
changed and restart:

```sh
# podman: a drop-in of the quadlet unit
mkdir -p /etc/containers/systemd/ovirt-autoscaling-ui.container.d
printf '[Container]\nImage=ovirt-autoscaling-ui:latest\n' \
  > /etc/containers/systemd/ovirt-autoscaling-ui.container.d/60-image.conf
systemctl daemon-reload
# docker: IMAGE= in /etc/ovirt-autoscaling-ui/ui.env
echo IMAGE=ovirt-autoscaling-ui:latest >> /etc/ovirt-autoscaling-ui/ui.env

systemctl restart ovirt-autoscaling-ui
```

The RPM changes only when the plugin, the Apache config or the units change.

## Checks

```sh
/usr/libexec/ovirt-autoscaling-ui/engine     # podman or docker
systemctl status ovirt-autoscaling-ui
curl -s http://127.0.0.1:8097/healthz
curl -sk https://$(hostname -f)/ovirt-autoscaling-ui/healthz
cat /run/ovirt-autoscaling-ui/auto.env
journalctl -u ovirt-autoscaling-ui
```

`502` in the UI with "The autoscaling service is not reachable": check
`systemctl status ovirt-autoscaling` and `AUTOSCALING_URL` in `auto.env`.
Service info shows whether the engine API (VM and template names) and
ovirt-provider-ovn (names of load balancers and pools) work; the latter needs
the user to be allowed by the auth plugin of the provider.

## Building

```sh
make image            # production image ovirt-autoscaling-ui:<version> and :latest
make image-tar PLATFORM=linux/amd64   # image tarball for the -image RPM
make rpm              # dist/rpmbuild/el9/RPMS/...: -podman and -docker (the -image RPM too when the tarball exists)
make rpm EL=8         # the same for el8 (or EL=10), without the -image RPM
```

The RPMs are built on AlmaLinux of the same version, the image on AlmaLinux 9
only.
