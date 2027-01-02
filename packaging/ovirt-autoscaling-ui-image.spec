# Offline installation: the UI container image as an RPM. Loads the image
# into the storage of the engine that runs the UI (podman or docker, as the
# installed -podman or -docker plugin package says) under the name the units
# use (no registry access needed on the engine host). Podman resolves the
# short name to localhost/..., docker gets a tag with the short name.
#
#   rpmbuild -bb --define 'ui_version 0.3.0' --target x86_64 ...

%{!?ui_version: %global ui_version 0.0.0}
%global service ovirt-autoscaling-ui
%global local_image localhost/ovirt-autoscaling-ui:%{ui_version}
%global unit_image ovirt-autoscaling-ui:%{ui_version}
# the tarball is a container image, nothing to strip or inspect
%global debug_package %{nil}
%global __os_install_post %{nil}

Name:           ovirt-autoscaling-ui-image
Version:        %{ui_version}
# one package for every EL: the image is the same
Release:        1
Summary:        Container image of the oVirt Autoscaling UI, for hosts without registry access
License:        GPLv2
URL:            https://github.com/Ride7Thus/ovirt-autoscaling-gui
Source0:        ovirt-autoscaling-ui-image.tar
Source1:        LICENSE
ExclusiveArch:  x86_64 aarch64

Requires:       ovirt-autoscaling-ui-plugin = %{version}
Requires:       (podman >= 4.4 or /usr/bin/docker)

%description
The container image of ovirt-autoscaling-ui (%{unit_image}). Installing
it loads the image into podman or docker, whichever runs the %{service}
unit, and restarts the unit with it.

%prep
cp %{SOURCE1} .

%build

%install
install -D -m 0644 %{SOURCE0} %{buildroot}%{_datadir}/%{service}/image.tar

%post
if [ "$(%{_libexecdir}/%{service}/engine 2>/dev/null)" = docker ]; then
    docker load -q -i %{_datadir}/%{service}/image.tar >/dev/null && \
        docker tag %{local_image} %{unit_image} || :
else
    podman load -q -i %{_datadir}/%{service}/image.tar >/dev/null || :
fi
systemctl daemon-reload >/dev/null 2>&1 || :
systemctl try-restart %{service}.service >/dev/null 2>&1 || systemctl start %{service}.service >/dev/null 2>&1 || :

%postun
systemctl daemon-reload >/dev/null 2>&1 || :
if [ $1 -eq 0 ]; then
    if command -v podman >/dev/null 2>&1; then podman rmi %{local_image} >/dev/null 2>&1 || :; fi
    if command -v docker >/dev/null 2>&1; then docker rmi %{unit_image} %{local_image} >/dev/null 2>&1 || :; fi
    systemctl try-restart %{service}.service >/dev/null 2>&1 || :
fi

%files
%license LICENSE
%{_datadir}/%{service}/image.tar

%changelog
* Sat Jan 02 2027 Ride7Thus <dred924@gmail.com> - 0.9.0-1
- Image of ovirt-autoscaling-ui 0.9.0: what other services manage; built on
  AlmaLinux 9, one package for el8, el9 and el10

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.8.1-1
- Image of ovirt-autoscaling-ui 0.8.1: icons of the VM statuses

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.8.0-1
- Image of ovirt-autoscaling-ui 0.8.0: affinity groups of autoscaling groups

* Fri Jan 01 2027 Ride7Thus <dred924@gmail.com> - 0.7.0-1
- Image of ovirt-autoscaling-ui 0.7.0: links to the objects, live events

* Mon Dec 28 2026 Ride7Thus <dred924@gmail.com> - 0.6.1-1
- Image of ovirt-autoscaling-ui 0.6.1; the package has the architecture of the
  image (an image cross-built with make image-tar PLATFORM=... got the one of
  the build host)

* Sun Dec 27 2026 Ride7Thus <dred924@gmail.com> - 0.6.0-1
- Image of ovirt-autoscaling-ui 0.6.0: for ovirt-autoscaling 2.1 (no Kubernetes, unique group names, group networks)

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.5.0-1
- Image of ovirt-autoscaling-ui 0.5.0: the lifecycle helper of launch template versions

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.4.0-1
- Image of ovirt-autoscaling-ui 0.4.0: instance refresh and maximum instance lifetime

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.3.0-1
- Image of ovirt-autoscaling-ui 0.3.0: load balancing, instance health and standby

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.2.0-1
- Image of ovirt-autoscaling-ui 0.2.0: launch templates and lifecycle

* Sat Dec 26 2026 Ride7Thus <dred924@gmail.com> - 0.1.0-1
- Container image of ovirt-autoscaling-ui for offline installation
