# ovirt-autoscaling-gui

oVirt WebAdmin UI for [ovirt-autoscaling](https://github.com/Ride7Thus/ovirt-autoscaling)
2.0: **Compute -> Autoscaling**.

- Dashboard: groups, instances by lifecycle state, capacity, the controller,
  what needs attention.
- Autoscaling groups: create, edit, set desired capacity, remove; details with
  instances and scaling policies.
- Launch templates: what the VMs of a group start with (oVirt template,
  size or instance type, vNIC profiles, placement, cloud-init / ignition /
  sysprep, custom properties) in immutable versions; Default and Latest,
  compare two versions, new version with the objects of the engine.
- Instances: lifecycle state, launch template version, VM status and host,
  terminate (drain or immediately, with or without decrementing the desired
  capacity).
- Cluster profiles and service info. English and Russian.

The WebAdmin plugin only adds the menu item; the UI is a React + PatternFly 5
page served by a small Fastify server (BFF) in a container on the engine
host, behind the engine's Apache. It uses the SSO token of the WebAdmin
session.

![Dashboard](screenshots/01-dashboard/01-dashboard.png)

All screenshots: [screenshots/index.html](screenshots/index.html).

## Documentation

- [docs/install.md](docs/install.md) — packages, installation, configuration
- [docs/architecture.md](docs/architecture.md) — plugin, BFF, token handshake, contract
- [docs/development.md](docs/development.md) — `make dev`, tests, screenshots

## License

GPLv2, see [LICENSE](LICENSE). Authors: [AUTHORS](AUTHORS).
