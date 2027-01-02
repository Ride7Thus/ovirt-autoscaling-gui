# oVirt WebAdmin UI plugin (Compute -> Autoscaling) for ovirt-autoscaling.
# The plugin only adds the menu entry; the UI runs as a container on the
# engine host behind the engine's Apache. One package per container engine,
# the two conflict with each other:
#   ovirt-autoscaling-ui-plugin-podman  quadlet unit (podman >= 4.4)
#   ovirt-autoscaling-ui-plugin-docker  systemd unit running docker
# Both provide ovirt-autoscaling-ui-plugin and install the same plugin,
# Apache configuration, prepare unit and ui.env; the unit is named
# ovirt-autoscaling-ui in both.
#
#   rpmbuild -ba --define 'ui_version 0.3.0' [--define 'ui_image ovirt-autoscaling-ui:latest'] ...

%{!?ui_version: %global ui_version 0.0.0}
# a local image name without registry: built, loaded (the -image RPM) or
# pulled and tagged on the host; the units never pull
%{!?ui_image: %global ui_image ovirt-autoscaling-ui:%{ui_version}}
%global service ovirt-autoscaling-ui
%global ui_port 8097

Name:           ovirt-autoscaling-ui-plugin
Version:        %{ui_version}
Release:        1%{?dist}
Summary:        oVirt WebAdmin UI for ovirt-autoscaling (Compute -> Autoscaling)
License:        GPLv2
URL:            https://github.com/Ride7Thus/ovirt-autoscaling-gui
Source0:        %{name}-%{version}.tar.gz
BuildArch:      noarch

%if 0%{?rhel} == 8
BuildRequires:  systemd
%else
BuildRequires:  systemd-rpm-macros
%endif

%global common_requires \
Provides:       %{name} = %{version}-%{release} \
Requires:       httpd \
Requires:       mod_ssl \
Requires:       python3 \
Requires:       curl \
Requires(post): policycoreutils-python-utils \
Requires(postun): policycoreutils-python-utils \
Recommends:     ovirt-autoscaling-service \
Recommends:     ovirt-engine-webadmin-portal

%global common_description \
Web UI of ovirt-autoscaling in oVirt WebAdmin: autoscaling groups with\
their instances and scaling policies, desired capacity, termination of\
instances, cluster profiles, a dashboard and the state of the service.\
It opens from Compute -> Autoscaling.\
\
The package installs the WebAdmin UI plugin (AutoscalingPlugin), the Apache\
configuration that serves /ovirt-autoscaling-ui/ and the unit %{service}\
that runs the UI container (%{ui_image}).

%description
%{common_description}

%package podman
Summary:        oVirt WebAdmin UI for ovirt-autoscaling, run with podman
%{common_requires}
Requires:       podman >= 4.4
Conflicts:      %{name}-docker

%description podman
%{common_description}
The container runs with podman: a quadlet unit in
/etc/containers/systemd.

%package docker
Summary:        oVirt WebAdmin UI for ovirt-autoscaling, run with docker
%{common_requires}
Requires:       /usr/bin/docker
Conflicts:      %{name}-podman

%description docker
%{common_description}
The container runs with docker: a systemd unit running docker run.

%prep
%setup -q

%build

%install
install -d %{buildroot}%{_datadir}/ovirt-engine/ui-plugins/autoscaling-resources
install -m 0644 plugin/autoscaling.json %{buildroot}%{_datadir}/ovirt-engine/ui-plugins/autoscaling.json
install -m 0644 plugin/autoscaling-resources/* %{buildroot}%{_datadir}/ovirt-engine/ui-plugins/autoscaling-resources/
install -D -m 0644 packaging/httpd/z-ovirt-autoscaling-ui.conf %{buildroot}%{_sysconfdir}/httpd/conf.d/z-ovirt-autoscaling-ui.conf
install -D -m 0640 packaging/ovirt-autoscaling-ui.env %{buildroot}%{_sysconfdir}/%{service}/ui.env
install -D -m 0755 packaging/libexec/prepare %{buildroot}%{_libexecdir}/%{service}/prepare
install -D -m 0755 packaging/libexec/engine %{buildroot}%{_libexecdir}/%{service}/engine
install -D -m 0644 packaging/systemd/%{service}-prepare.service %{buildroot}%{_unitdir}/%{service}-prepare.service

sed 's|@IMAGE@|%{ui_image}|' packaging/systemd/%{service}.container > %{service}.container
install -D -m 0644 %{service}.container %{buildroot}%{_sysconfdir}/containers/systemd/%{service}.container
install -d %{buildroot}%{_sysconfdir}/containers/systemd/%{service}.container.d

sed 's|@IMAGE@|%{ui_image}|' packaging/systemd/%{service}-docker.service > %{service}.service
install -D -m 0644 %{service}.service %{buildroot}%{_unitdir}/%{service}.service

cat > common.files <<EOF
%%license LICENSE
%%doc README.md AUTHORS docs/install.md
%{_datadir}/ovirt-engine/ui-plugins/autoscaling.json
%{_datadir}/ovirt-engine/ui-plugins/autoscaling-resources/
%%config(noreplace) %{_sysconfdir}/httpd/conf.d/z-ovirt-autoscaling-ui.conf
%%dir %{_sysconfdir}/%{service}
%%config(noreplace) %%attr(0640,root,root) %{_sysconfdir}/%{service}/ui.env
%{_unitdir}/%{service}-prepare.service
%%dir %{_libexecdir}/%{service}
%{_libexecdir}/%{service}/prepare
%{_libexecdir}/%{service}/engine
EOF

%global common_post \
semanage port -a -t http_port_t -p tcp %{ui_port} 2>/dev/null || semanage port -m -t http_port_t -p tcp %{ui_port} 2>/dev/null || : \
systemctl daemon-reload >/dev/null 2>&1 || : \
if [ $1 -eq 1 ]; then \
    systemctl start %{service}.service >/dev/null 2>&1 || : \
else \
    systemctl try-restart %{service}.service >/dev/null 2>&1 || : \
fi \
systemctl try-reload-or-restart httpd.service >/dev/null 2>&1 || : \
if [ $1 -eq 1 ]; then \
    echo "ovirt-autoscaling-ui: image %{ui_image}; reload oVirt WebAdmin to see Compute -> Autoscaling." \
    if [ -e %{_datadir}/ovirt-engine/ui-plugins/autoscaling-plugin.json ]; then \
        echo "ovirt-autoscaling-ui: remove the old manual plugin %{_datadir}/ovirt-engine/ui-plugins/autoscaling-plugin.json (see docs/install.md)" \
    fi \
fi

%global common_preun \
if [ $1 -eq 0 ]; then \
    systemctl stop %{service}.service >/dev/null 2>&1 || : \
    systemctl disable %{service}.service >/dev/null 2>&1 || : \
fi

%global common_postun \
systemctl daemon-reload >/dev/null 2>&1 || : \
if [ $1 -eq 0 ]; then \
    semanage port -d -t http_port_t -p tcp %{ui_port} 2>/dev/null || : \
    systemctl try-reload-or-restart httpd.service >/dev/null 2>&1 || : \
fi

%post podman
%{common_post}

%post docker
systemctl daemon-reload >/dev/null 2>&1 || :
systemctl enable %{service}.service >/dev/null 2>&1 || :
%{common_post}

%preun podman
%{common_preun}

%preun docker
%{common_preun}

%postun podman
%{common_postun}

%postun docker
%{common_postun}

%files podman -f common.files
%{_sysconfdir}/containers/systemd/%{service}.container
%dir %{_sysconfdir}/containers/systemd/%{service}.container.d

%files docker -f common.files
%{_unitdir}/%{service}.service

%changelog
* Sat Jan 02 2027 Ride7Thus <dred924@gmail.com> - 0.9.0-1
- Groups, instances, launch templates and notification targets that another
  service, such as Kubernetes, made for itself (needs ovirt-autoscaling 2.4):
  the lists leave them out until "Show managed" is on, they are read only and
  their pages lead to that service
- Dashboard: managed groups are counted apart, their events stay
- Load balancers of groups: an application one (HTTP, HTTPS, needs
  ovirt-loadbalancing-provider) or a network one, made with the group or later
- Load balancers and pools open in the UI of ovirt-loadbalancing-provider when it
  is installed
- Built for el8, el9 and el10

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.8.1-1
- Every VM status has its own icon; the question mark is only for an unknown one

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.8.0-1
- Affinity groups of a group (needs ovirt-autoscaling 2.3): one the service
  makes, VMs on different hosts or on one, with a soft or a hard rule, or
  existing ones of oVirt; a warning when the cluster has too few hosts
- Instances that wait for a host, with the answer of the engine
- Suspended processes of a group: unhealthy instances are not replaced, or the
  instances are not checked
- The hints of all forms are behind a round question mark

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.7.0-1
- Names instead of IDs, as links: VMs, clusters, hosts, templates, networks
  and vNIC profiles to WebAdmin, load balancers, pools, subnets and security
  groups to the UI of ovirt-provider-ovn
- Dashboard: the last events of all groups (needs ovirt-autoscaling 2.2)
- Dates in the locale of the browser; SSH keys are behind a button

* Mon Dec 28 2026 Ride7Thus <dred924@gmail.com> - 0.6.1-1
- 0.6.1, released with ovirt-autoscaling 2.1.1: prepare names a configuration
  file it cannot parse and the kind of error, not the error message, which
  quotes the line (a password of conf.d could reach the journal)

* Sun Dec 27 2026 Ride7Thus <dred924@gmail.com> - 0.6.0-1
- For ovirt-autoscaling 2.1: the service no longer calls Kubernetes, so the
  Kubernetes node option of groups and the cpu_requests / ram_requests
  metrics of scaling policies are gone
- Group names are unique: the dialog flags a taken name, 409 is shown
- Lifecycle actions of an instance: Extend wait (record-lifecycle-action-heartbeat)
- Notification targets: secrets are stored encrypted; 503 of a service
  without its secret key is shown
- Service info: the engine user of the service, with a warning while it is
  admin@internal (ovirt-autoscaling-setup engine-user)
- Group networks: NICs of the VMs on networks of the group with security
  groups of ovirt-provider-ovn (external networks only); the vNIC profiles
  the service keeps for them, current and former; instances on a former
  network are marked

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.5.0-1
- Launch template versions: the lifecycle helper of the instance metadata (on by default)

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.4.0-1
- Instance refresh: start (new launch template version, batches, warmup, checkpoints, auto rollback), progress, history, cancel, rollback
- Maximum instance lifetime of a group; instances to be replaced are marked

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.3.0-1
- Load balancing: pools of ovirt-provider-ovn attached to a group, members, deregistration delay
- Health: health check and grace period, instance maintenance policy, set-health, standby
- prepare: PROVIDER_KEYSTONE_URL from [LOAD_BALANCING] keystone-url of ovirt-autoscaling

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.2.0-1
- Launch templates: versions, Default and Latest, compare, new version with the objects of the engine
- Lifecycle: hooks, notifications and activity of a group; notification targets with Test
- Instances: termination notice with a countdown, graceful or force terminate, detach,
  scale-in protection, completing lifecycle actions

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.1.0-1
- Rewrite for ovirt-autoscaling 2.0 (API /v2, contracts/autoscaling-v2.yaml)
- Compute -> Autoscaling, the last item of the menu; SSO token of WebAdmin
- Dashboard, groups (instances, scaling policies), instances, cluster profiles, service info
- UI container with a BFF behind the engine's Apache; -podman and -docker packages
