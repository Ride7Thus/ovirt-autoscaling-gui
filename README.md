# AutoScaling UI Plugin for oVirt WebAdmin

This repository contains an oVirt **Administration Portal (WebAdmin)** UI plugin that adds an **AutoScaling** entry to the left-side menu and opens the plugin UI inside WebAdmin.

## Repository layout

```text
.
├── autoscaling-plugin.json
├── scripts
│   └── install.sh
├── autoscaling-resources
│   ├── autoscaling-tab.html
│   ├── css
│   │   ├── autoscaling.css
│   │   └── bkp.css
│   ├── js
│   │   ├── api-client.js
│   │   └── main.js
│   ├── plugin.html
│   └── plugin.js
└── README.md
```

## Prerequisites

- oVirt Engine (WebAdmin)
- Autoscaling API reachable from the WebAdmin origin (recommended via a reverse proxy path like `/autoscaling-api`)

## Install (Engine host)

Run the installation on the **oVirt Engine host** (not on your laptop):

1) Copy the plugin descriptor and resources to oVirt UI plugins directories:

- Descriptor JSON:
  - `/usr/share/ovirt-engine/ui-plugins/autoscaling-plugin.json`
- Resources directory (must match `resourcePath` from the descriptor):
  - `/usr/share/ovirt-engine/ui-plugins/<resourcePath>/...`

2) (Recommended) Create an override config file:

- `/etc/ovirt-engine/ui-plugins/autoscaling-plugin-config.json`

This config is the correct place to enable/disable the plugin and to pass runtime options like `apiBaseUrl`.

3) Refresh WebAdmin:

- Log out and log in again, or do a hard refresh (Ctrl+F5).

## Apache httpd reverse proxy (recommended)

If your WebAdmin is served over HTTPS, calling a plain `http://<engine>:8000` API from the browser may be blocked (mixed content) and/or require CORS.

The recommended approach is to expose the autoscaling service under the same WebAdmin origin via **Apache httpd** reverse proxy, e.g. `/autoscaling-api/` -> `http://127.0.0.1:8000/`.

### Example httpd config (Engine host)

Create a config file on the oVirt Engine host:

- `/etc/httpd/conf.d/autoscaling-proxy.conf`

With contents:

```apache
ProxyPreserveHost On

ProxyPass        /autoscaling-api/  http://127.0.0.1:8000/
ProxyPassReverse /autoscaling-api/  http://127.0.0.1:8000/

# Optional CORS (usually not needed if you use relative URL from same origin)
<Location "/autoscaling-api/">
    Header always set Access-Control-Allow-Origin "*"
    Header always set Access-Control-Allow-Methods "GET"
    Header always set Access-Control-Allow-Headers "Content-Type, Authorization"
</Location>
```

Restart httpd:

```bash
sudo systemctl restart httpd
```

### Plugin configuration

Configure the plugin to use the proxied endpoint:

- `apiBaseUrl: /autoscaling-api`

## Install via script

A helper script is provided:

```bash
sudo ./scripts/install.sh --api-base /autoscaling-api
```

## Uninstall

```bash
sudo ./scripts/install.sh --uninstall
```

## Quick verification

After installation, the host page should be reachable:

```text
https://<engine-fqdn>/ovirt-engine/webadmin/plugin/<PluginName>/plugin.html
```

If you get a 404, verify that:

- `name` in `autoscaling-plugin.json` matches `parent.pluginApi('<name>')` in the plugin JS
- `resourcePath` in the descriptor matches the directory name under `/usr/share/ovirt-engine/ui-plugins/`

## Troubleshooting

- **API calls fail**: use a relative `apiBaseUrl` (e.g. `/autoscaling-api`) to avoid browser mixed-content/CORS issues.
- **Menu item not visible**: double-check descriptor fields (`name`, `url`, `resourcePath`) and reload WebAdmin.
