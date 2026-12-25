/* main.js — AutoScaling WebAdmin UI */

let apiClient;
let previousData = null;

// Auto-refresh state (no overlapping runs)
let refreshTimerId = null;
let refreshStopped = false;

function initAPI() {
  const API_BASE_URL = "/autoscaling-api";
  apiClient = new AutoScalingAPIClient(API_BASE_URL);
}

/* Persist scroll position between reloads */
function saveScrollPosition() {
  localStorage.setItem("scrollPosition", window.scrollY || window.pageYOffset);
}

function restoreScrollPosition() {
  const savedPosition = localStorage.getItem("scrollPosition");
  if (savedPosition) window.scrollTo(0, parseInt(savedPosition, 10));
}

window.addEventListener("scroll", saveScrollPosition);

/* Safe polling: schedule next run only after current completes */
function startAutoRefresh(intervalMs = 15000) {
  stopAutoRefresh();
  refreshStopped = false;

  const tick = async () => {
    if (refreshStopped) return;

    try {
      await loadAutoscalingGroups();
    } finally {
      if (!refreshStopped) refreshTimerId = window.setTimeout(tick, intervalMs);
    }
  };

  tick();
}

function stopAutoRefresh() {
  refreshStopped = true;
  if (refreshTimerId) {
    window.clearTimeout(refreshTimerId);
    refreshTimerId = null;
  }
}

/* UI helpers */
function renderEmptyState(container) {
  container.innerHTML = `
    <div class="empty-state">
      <i class="fas fa-inbox"></i>
      <h3>No autoscaling groups</h3>
      <p>Create your first autoscaling group via Terraform</p>
      <pre>resource "ovascale_group" "dal2-terraform-runner" {
  name                             = "dal2-terraform-runner"
  template_id                      = var.dal2-terraform-runner-template
  cluster_configuration_profile_id = ovascale_profile.dal2-profile.id
  min_size                         = 3
  max_size                         = 7
  desired_capacity                 = 3
  ansible_role                     = "terraform-runner"
  soft_scale_down_enabled          = false
  naming_template                  = "dal2-terraform-runner"

  lifecycle {
    ignore_changes = [
      desired_capacity
    ]
  }
}</pre>
    </div>
  `;
}

function indexInstancesByGroupId(instances) {
  const m = new Map();
  for (const inst of instances || []) {
    const gid = inst.autoscaling_group_id;
    if (!gid) continue;
    if (!m.has(gid)) m.set(gid, []);
    m.get(gid).push(inst);
  }
  return m;
}

async function fetchRulesByGroupId(groups) {
  const pairs = await Promise.all(
    (groups || []).map(async (g) => {
      const rules = await apiClient.fetchGroupRules(g.id);
      return [g.id, rules || []];
    })
  );
  return new Map(pairs);
}

/* Remove DOM cards for groups that no longer exist */
function removeStaleCards(groups) {
  const ids = new Set((groups || []).map((g) => String(g.id)));
  document.querySelectorAll("[data-group-id]").forEach((card) => {
    const id = card.getAttribute("data-group-id");
    if (id && !ids.has(String(id))) card.remove();
  });
}

/* Main data loader + reconcile */
async function loadAutoscalingGroups() {
  const loading = document.getElementById("loading");
  const errorContainer = document.getElementById("error-container");
  const container = document.getElementById("groups-container");

  if (!loading || !container) return;

  const isFirstLoad = !container.hasChildNodes();
  if (isFirstLoad) loading.style.display = "block";

  errorContainer.innerHTML = "";

  try {
    const [groups, instances] = await Promise.all([
      apiClient.fetchAutoscalingGroups(),
      apiClient.fetchInstances(),
    ]);

    loading.style.display = "none";

    if (!groups || groups.length === 0) {
      container.innerHTML = "";
      renderEmptyState(container);
      previousData = { groups: [], instances: [] };
      return;
    }

    const instancesByGroupId = indexInstancesByGroupId(instances || []);
    const rulesByGroupId = await fetchRulesByGroupId(groups);

    // Reconcile deletions
    removeStaleCards(groups);

    // First load clears everything, updates keep existing nodes when possible
    if (isFirstLoad || !previousData) container.innerHTML = "";

    // Update existing + create missing
    for (const group of groups) {
      const groupInstances = instancesByGroupId.get(group.id) || [];
      const rules = rulesByGroupId.get(group.id) || [];

      const existing = document.querySelector(`[data-group-id="${group.id}"]`);
      if (existing) updateGroupCard(group, groupInstances, rules);
      else renderGroupCard(container, group, groupInstances, rules);
    }

    previousData = { groups, instances };

    if (isFirstLoad) restoreScrollPosition();
  } catch (error) {
    loading.style.display = "none";
    errorContainer.innerHTML = `
      <div class="error-alert">
        <h4 class="error-title">
          <i class="fas fa-exclamation-circle"></i>
          Connection Error
        </h4>
        <div>${escapeHtml(error.message)}</div>
        <div class="error-hint">
          Check that API is running at <strong>${escapeHtml(apiClient?.baseUrl || "")}</strong>
        </div>
      </div>
    `;
  }
}

/* Update an existing group card in-place */
function updateGroupCard(group, instances, rules) {
  const card = document.querySelector(`[data-group-id="${group.id}"]`);
  if (!card) return;

  const runningInstances = (instances || []).filter((i) => i.status === "up").length;
  const provisionedInstances = (instances || []).filter((i) => i.provisioned === true).length;

  // Header: title and status badge
  const title = card.querySelector(".group-title");
  if (title) {
    const icon = title.querySelector("i");
    title.innerHTML = "";
    if (icon) title.appendChild(icon);
    title.appendChild(document.createTextNode(" " + (group.name || "")));
  }

  const badge = card.querySelector(".status-badge");
  if (badge) {
    const inactive = !!group.marked_for_deletion;
    badge.classList.toggle("status-active", !inactive);
    badge.classList.toggle("status-inactive", inactive);
    badge.textContent = inactive ? "Marked for Deletion" : "Active";
  }

  // Description: create/update/remove
  const headerEl = card.querySelector(".group-header");
  if (headerEl) {
    let descEl = card.querySelector(".description");
    const hasDesc = !!(group.description && String(group.description).trim());
    if (hasDesc) {
      if (!descEl) {
        descEl = document.createElement("div");
        descEl.className = "description";
        headerEl.insertAdjacentElement("afterend", descEl);
      }
      descEl.textContent = group.description;
    } else if (descEl) {
      descEl.remove();
    }
  }

  // Stats: update all
  const setStat = (cls, value) => {
    const el = card.querySelector(`${cls} .stat-value`);
    if (el) el.textContent = String(value);
  };

  setStat(".stat-min", group.min_size);
  setStat(".stat-desired", group.desired_capacity);
  setStat(".stat-max", group.max_size);
  setStat(".stat-current", `${instances.length} / ${runningInstances}`);
  setStat(".stat-provisioned", provisionedInstances);
  setStat(".stat-rules", (rules || []).length);

  // Instances section
  const instancesId = `instances-${group.id}`;
  const instancesContent = document.getElementById(instancesId);
  const instancesHeader = card.querySelector(`[data-target="${instancesId}"]`);

  if (instancesHeader) {
    const headerSpan = instancesHeader.querySelector("span");
    if (headerSpan) headerSpan.textContent = `Instances (${instances.length})`;
  }

  if (instancesContent) {
    instancesContent.innerHTML =
      instances.length > 0
        ? instances
            .map(
              (inst) => `
          <div class="instance-item">
            <div class="instance-info">
              <span class="instance-name">${escapeHtml(group.naming_template)}-${String(inst.id || "").slice(-6)}</span>
              <div class="instance-details">VM ID: ${escapeHtml(inst.id || "N/A")}</div>
            </div>
            <div class="instance-meta">
              <div class="instance-state" style="color: ${getStateColor(inst.status)};">
                ${escapeHtml((inst.status || "unknown").toUpperCase())}
              </div>
              ${
                inst.provisioned
                  ? '<span class="provisioned-badge">✓ Ready</span>'
                  : '<span class="pending-badge">⏳ Provisioning</span>'
              }
              <div class="instance-details">
                ${inst.created_at ? new Date(inst.created_at).toLocaleString("ru-RU") : ""}
              </div>
            </div>
          </div>
        `
            )
            .join("")
        : '<p class="no-instances">No instances</p>';
  }

  // Rules section
  const rulesId = `rules-${group.id}`;
  const rulesContent = document.getElementById(rulesId);
  const rulesHeader = card.querySelector(`[data-target="${rulesId}"]`);

  if (rulesHeader) {
    const headerSpan = rulesHeader.querySelector("span");
    if (headerSpan) headerSpan.textContent = `Scaling Rules (${(rules || []).length})`;
  }

  if (rulesContent) {
    const sortedRules = [...(rules || [])].sort((a, b) => {
      const aUp = a.comparison_operator === ">" || a.comparison_operator === ">=";
      const bUp = b.comparison_operator === ">" || b.comparison_operator === ">=";
      if (aUp && !bUp) return -1;
      if (!aUp && bUp) return 1;
      return 0;
    });

    rulesContent.innerHTML =
      sortedRules.length > 0
        ? sortedRules.map((r) => renderScalingRule(r)).join("")
        : '<p class="no-rules">No scaling rules configured</p>';
  }
}

/* Full card render (used for first load or newly created groups) */
function renderGroupCard(container, group, instances, rules) {
  const card = document.createElement("div");
  card.className = "group-card";
  card.setAttribute("data-group-id", group.id);

  const statusClass = group.marked_for_deletion ? "status-inactive" : "status-active";
  const statusText = group.marked_for_deletion ? "Marked for Deletion" : "Active";

  const runningInstances = (instances || []).filter((i) => i.status === "up").length;
  const provisionedInstances = (instances || []).filter((i) => i.provisioned === true).length;

  const instancesId = `instances-${group.id}`;
  const rulesId = `rules-${group.id}`;

  const instancesCollapsed = localStorage.getItem(instancesId) === "collapsed";
  const rulesCollapsed = localStorage.getItem(rulesId) === "collapsed";

  const sortedRules = [...(rules || [])].sort((a, b) => {
    const aUp = a.comparison_operator === ">" || a.comparison_operator === ">=";
    const bUp = b.comparison_operator === ">" || b.comparison_operator === ">=";
    if (aUp && !bUp) return -1;
    if (!aUp && bUp) return 1;
    return 0;
  });

  card.innerHTML = `
    <div class="group-header">
      <h2 class="group-title">
        <i class="fas fa-layer-group"></i>
        ${escapeHtml(group.name)}
      </h2>
      <span class="status-badge ${statusClass}">${statusText}</span>
    </div>

    ${group.description ? `<div class="description">${escapeHtml(group.description)}</div>` : ""}

    <div class="group-stats">
      <div class="stat-item stat-min">
        <div class="stat-label">Min Size</div>
        <div class="stat-value">${group.min_size}</div>
      </div>
      <div class="stat-item stat-desired">
        <div class="stat-label">Desired</div>
        <div class="stat-value">${group.desired_capacity}</div>
      </div>
      <div class="stat-item stat-max">
        <div class="stat-label">Max Size</div>
        <div class="stat-value">${group.max_size}</div>
      </div>
      <div class="stat-item stat-current">
        <div class="stat-label">Current / Running</div>
        <div class="stat-value">${instances.length} / ${runningInstances}</div>
      </div>
      <div class="stat-item stat-provisioned">
        <div class="stat-label">Provisioned</div>
        <div class="stat-value">${provisionedInstances}</div>
      </div>
      <div class="stat-item stat-rules">
        <div class="stat-label">Scaling Rules</div>
        <div class="stat-value">${(rules || []).length}</div>
      </div>
    </div>

    <div class="collapsible-section">
      <div class="collapsible-header" data-target="${instancesId}">
        <i class="fas fa-chevron-down collapse-icon" id="${instancesId}-icon" style="transform: rotate(${instancesCollapsed ? "-90deg" : "0deg"});"></i>
        <i class="fas fa-server"></i>
        <span>Instances (${instances.length})</span>
      </div>
      <div class="collapsible-content ${instancesCollapsed ? "collapsed" : "expanded"}" id="${instancesId}">
        ${
          instances.length > 0
            ? instances
                .map(
                  (inst) => `
          <div class="instance-item">
            <div class="instance-info">
              <span class="instance-name">${escapeHtml(group.naming_template)}-${String(inst.id || "").slice(-6)}</span>
              <div class="instance-details">VM ID: ${escapeHtml(inst.id || "N/A")}</div>
            </div>
            <div class="instance-meta">
              <div class="instance-state" style="color: ${getStateColor(inst.status)};">
                ${escapeHtml((inst.status || "unknown").toUpperCase())}
              </div>
              ${
                inst.provisioned
                  ? '<span class="provisioned-badge">✓ Ready</span>'
                  : '<span class="pending-badge">⏳ Provisioning</span>'
              }
              <div class="instance-details">
                ${inst.created_at ? new Date(inst.created_at).toLocaleString("ru-RU") : ""}
              </div>
            </div>
          </div>
        `
                )
                .join("")
            : '<p class="no-instances">No instances</p>'
        }
      </div>
    </div>

    <div class="collapsible-section">
      <div class="collapsible-header" data-target="${rulesId}">
        <i class="fas fa-chevron-down collapse-icon" id="${rulesId}-icon" style="transform: rotate(${rulesCollapsed ? "-90deg" : "0deg"});"></i>
        <i class="fas fa-ruler-combined"></i>
        <span>Scaling Rules (${(rules || []).length})</span>
      </div>
      <div class="collapsible-content ${rulesCollapsed ? "collapsed" : "expanded"}" id="${rulesId}">
        ${
          sortedRules.length > 0
            ? sortedRules.map((r) => renderScalingRule(r)).join("")
            : '<p class="no-rules">No scaling rules configured</p>'
        }
      </div>
    </div>
  `;

  container.appendChild(card);

  // Bind collapse toggles
  const instancesHeader = card.querySelector(`[data-target="${instancesId}"]`);
  const rulesHeader = card.querySelector(`[data-target="${rulesId}"]`);
  if (instancesHeader) instancesHeader.addEventListener("click", () => toggleCollapse(instancesId));
  if (rulesHeader) rulesHeader.addEventListener("click", () => toggleCollapse(rulesId));
}

function renderScalingRule(rule) {
  const isScaleUp = rule.comparison_operator === ">" || rule.comparison_operator === ">=";

  const operatorText =
    {
      ">": "greater than",
      "<": "less than",
      ">=": "greater than or equal",
      "<=": "less than or equal",
      "==": "equal to",
    }[rule.comparison_operator] || rule.comparison_operator;

  const metricUnit = rule.metric_name === "cpu" || rule.metric_name === "ram" ? "%" : "";
  const actionText = isScaleUp ? "Add" : "Remove";
  const actionCount = Math.abs(rule.adjustment_value);

  return `
    <div class="rule-item ${isScaleUp ? "rule-scale-up" : "rule-scale-down"}">
      <div class="rule-unified">
        <div class="rule-zone rule-zone-type">
          <i class="fas ${isScaleUp ? "fa-arrow-up" : "fa-arrow-down"}"></i>
          <span class="rule-title">${isScaleUp ? "Scale Up" : "Scale Down"}</span>
        </div>

        <div class="rule-zone rule-zone-action">
          <span class="rule-type">${actionText} ${actionCount}</span>
        </div>

        <div class="rule-zone rule-zone-trigger">
          <i class="fas fa-chart-line"></i>
          <strong>Trigger:</strong> When <code>${escapeHtml(rule.metric_name)}</code> is
          <strong>${operatorText}</strong> <code>${escapeHtml(String(rule.threshold))}${metricUnit}</code>
        </div>

        <div class="rule-zone rule-zone-timing">
          <div class="rule-param">
            <i class="fas fa-clock"></i>
            <span>Evaluation: <strong>${escapeHtml(String(rule.evaluation_period))}m</strong></span>
          </div>
          ${
            rule.cooldown_period
              ? `
          <div class="rule-param">
            <i class="fas fa-hourglass-half"></i>
            <span>Cooldown: <strong>${escapeHtml(String(rule.cooldown_period))}m</strong></span>
          </div>
          `
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function toggleCollapse(elementId) {
  const content = document.getElementById(elementId);
  const icon = document.getElementById(`${elementId}-icon`);
  if (!content || !icon) return;

  if (content.classList.contains("expanded")) {
    content.classList.remove("expanded");
    content.classList.add("collapsed");
    icon.style.transform = "rotate(-90deg)";
    localStorage.setItem(elementId, "collapsed");
  } else {
    content.classList.remove("collapsed");
    content.classList.add("expanded");
    icon.style.transform = "rotate(0deg)";
    localStorage.setItem(elementId, "expanded");
  }
}

function getStateColor(status) {
  const colors = {
    up: "#3e8635",
    provisioned: "#f4c145",
    down: "#c9190b",
    terminating: "#ec7a08",
  };
  return colors[status] || "#6a6e73";
}

function escapeHtml(text) {
  if (!text) return "";
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

/* Expose for autoscaling-tab.html inline script */
window.initAPI = initAPI;
window.loadAutoscalingGroups = loadAutoscalingGroups;
window.startAutoRefresh = startAutoRefresh;
window.stopAutoRefresh = stopAutoRefresh;
