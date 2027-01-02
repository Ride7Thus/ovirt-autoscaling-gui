# ovirt-autoscaling-gui

oVirt WebAdmin UI for [ovirt-autoscaling](https://github.com/Ride7Thus/ovirt-autoscaling)
2.0: **Compute -> Autoscaling**.

- Dashboard: groups, instances by lifecycle state, capacity, the controller,
  what needs attention.
- Autoscaling groups: create, edit, set desired capacity, remove; details with
  instances, scaling policies, lifecycle hooks, notifications, load balancing,
  instance refresh and the activity of the group. The termination notice
  (seconds of warning before scale in, like the Spot interruption notice) and
  scale-in protection of new instances; the health check (oVirt, or oVirt and
  load balancers) with its grace period and the instance maintenance policy
  (min / max healthy %: how unhealthy instances are replaced); the maximum
  instance lifetime. Networks of a group: NICs of its VMs on networks of the
  group, with security groups of ovirt-provider-ovn on external networks; the
  vNIC profiles the service makes for them, current and former. Affinity group
  of a group: one the service makes (its VMs on different hosts or on one host,
  soft or hard rule) or existing ones of oVirt, with a warning when a hard rule
  needs more hosts than the cluster has.
- Instance refresh, like AWS: replace the instances of a group in batches
  (min / max healthy %, warmup, checkpoints, skip matching, protected
  instances), optionally with a new launch template version and auto
  rollback; progress and history, cancel and roll back. While a refresh
  runs, the launch template of the group is locked.
- Load balancing: pools of the load balancers of ovirt-provider-ovn attached
  to a group (load balancer → listener → pool, member port, subnet,
  deregistration delay), the members of the instances with their operating
  status; detach drains them first. A load balancer of the group itself:
  application (HTTP, HTTPS with a certificate; needs
  ovirt-loadbalancing-provider) or network (TCP, UDP), with its listeners and
  health check, made with the group or later and deleted with it; its address,
  state and the last error.
- Launch templates: what the VMs of a group start with (oVirt template,
  size or instance type, vNIC profiles, placement, cloud-init / ignition /
  sysprep, custom properties, the lifecycle helper that cloud-init installs
  with the metadata of the VM) in immutable versions; Default and Latest,
  compare two versions, new version with the objects of the engine.
- Instances: lifecycle state (AWS names, with a countdown to the termination
  time under the notice), launch template version, VM status and host;
  terminate (gracefully or force, with or without decrementing the desired
  capacity), detach, scale-in protection; the lifecycle actions of an instance
  and completing the one it waits for. Health: set an instance unhealthy (the
  group replaces it) or healthy again, the replacement and what it replaces;
  enter and exit standby; the pools an instance is a member of; "To be
  replaced" on instances an instance refresh or the maximum lifetime
  schedules for replacement; "Waits for a host" on VMs oVirt does not start
  because no host is suitable (an affinity rule, full hosts, no host up).
  Suspend the replacement of the unhealthy instances of a group, or its health
  checks.
- Notification targets: webhook (signed with HMAC-SHA256), Amazon SNS / SQS
  (or a compatible service), AMQP; write-only secrets, Test.
- Managed by other services: groups (with their instances), launch templates
  and notification targets that a service such as Kubernetes or load balancing
  made for itself. The lists leave them out until "Show managed" is on; they
  are read only and their pages open the page of that service. The dashboard
  counts them apart.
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
- [Maintainers.md](Maintainers.md) — contributing and releases

Releases with the RPMs: [GitHub releases](https://github.com/Ride7Thus/ovirt-autoscaling-gui/releases);
image: `ghcr.io/ride7thus/ovirt-autoscaling-ui`.

## License

GPLv2, see [LICENSE](LICENSE). Authors: [AUTHORS](AUTHORS).
