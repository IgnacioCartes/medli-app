const $ = (id) => document.getElementById(id);

let cachedModules = [];
let currentView = 'home';
let activeModuleView = null;
let homeModuleId = 'media-player';
let lastNavSignature = '';

function formatBytesGB(bytes) {
  return (bytes / 1024 ** 3).toFixed(1);
}

function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

async function setActiveView(viewName) {
  currentView = viewName;
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  const isHomeView = viewName === 'home';
  const isModuleView = viewName.startsWith('mod:');
  $('view-home').classList.toggle('hidden', !isHomeView);
  $('view-stats').classList.toggle('hidden', viewName !== 'stats');
  $('view-modules').classList.toggle('hidden', viewName !== 'modules');
  $('view-settings').classList.toggle('hidden', viewName !== 'settings');
  $('view-module-host').classList.toggle('hidden', !isModuleView);

  if (activeModuleView?.unmount) {
    activeModuleView.unmount();
    activeModuleView = null;
  }

  if (viewName === 'settings') {
    await loadSettings();
  }

  if (isHomeView || isModuleView) {
    const modId = isHomeView ? homeModuleId : viewName.slice(4);
    const mod = cachedModules.find((m) => m.id === modId);
    const host = isHomeView ? $('view-home') : $('view-module-host');
    if (!mod || !mod.uiEntry) {
      host.innerHTML = isHomeView
        ? `<div class="widget-card muted">The configured Home service (${homeModuleId}) is unavailable. Choose another service in Settings.</div>`
        : '<div class="widget-card muted">Module view unavailable.</div>';
      return;
    }
    try {
      const modView = await import(mod.uiEntry);
      if (currentView !== viewName) return;
      activeModuleView = modView;
      await modView.mount(host, { module: mod, apiBase: mod.baseRoute });
    } catch (err) {
      host.innerHTML = `<div class="widget-card muted">Failed to load module view: ${err instanceof Error ? err.message : String(err)}</div>`;
    }
  }
}

function moduleNavIcon(moduleId) {
  if (moduleId === 'media-player') {
    return `
      <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2"></rect>
        <path d="m10 9 5 3-5 3V9z"></path>
      </svg>`;
  }

  return `
    <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="9" y1="3" x2="9" y2="21"></line>
    </svg>`;
}

function renderDynamicNav(modules) {
  const uiModules = modules.filter((m) => Boolean(m.uiEntry));
  const signature = uiModules
    .map((m) => `${m.id}:${m.navLabel}:${m.status}:${m.uiEntry}`)
    .join('|');
  if (signature === lastNavSignature) return;
  lastNavSignature = signature;

  const navContainer = $('dynamic-nav');
  navContainer.innerHTML = '';

  for (const mod of uiModules) {
    const btn = document.createElement('button');
    btn.className = 'nav-item';
    btn.dataset.view = `mod:${mod.id}`;
    btn.classList.toggle('active', currentView === btn.dataset.view);
    btn.innerHTML = `${moduleNavIcon(mod.id)}<span></span>`;
    btn.querySelector('span').textContent = mod.navLabel || mod.name;
    btn.addEventListener('click', () => void setActiveView(btn.dataset.view));
    navContainer.appendChild(btn);
  }
}

async function moduleAction(id, action) {
  await fetch(`/api/modules/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
  });
  await refreshAll();
}

function renderServiceRow(mod) {
  const row = document.createElement('div');
  row.className = 'service-row';

  const nameCol = document.createElement('div');
  nameCol.className = 'service-name-col';

  const title = document.createElement('div');
  title.className = 'service-title';
  title.textContent = `${mod.name} `;
  const ver = document.createElement('span');
  ver.className = 'muted';
  ver.textContent = `v${mod.version}`;
  title.appendChild(ver);

  const desc = document.createElement('div');
  desc.className = 'service-desc';
  desc.textContent = mod.description;

  nameCol.appendChild(title);
  nameCol.appendChild(desc);

  const routeCol = document.createElement('div');
  routeCol.className = 'service-route';
  routeCol.textContent = mod.baseRoute;

  const statusCol = document.createElement('div');
  const badge = document.createElement('span');
  badge.className = `badge ${mod.status}`;
  badge.textContent = mod.status;
  statusCol.appendChild(badge);

  const actions = document.createElement('div');
  actions.className = 'service-actions';

  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'btn';
  if (mod.status === 'running') {
    toggleBtn.textContent = 'Stop';
    toggleBtn.onclick = () => moduleAction(mod.id, 'stop');
  } else {
    toggleBtn.textContent = 'Start';
    toggleBtn.onclick = () => moduleAction(mod.id, 'start');
  }
  actions.appendChild(toggleBtn);

  const restartBtn = document.createElement('button');
  restartBtn.className = 'btn';
  restartBtn.textContent = 'Restart';
  restartBtn.onclick = () => moduleAction(mod.id, 'restart');
  actions.appendChild(restartBtn);

  row.appendChild(nameCol);
  row.appendChild(routeCol);
  row.appendChild(statusCol);
  row.appendChild(actions);
  return row;
}

function renderModulesList() {
  const query = ($('service-filter').value || '').trim().toLowerCase();
  const filtered = query
    ? cachedModules.filter(
        (m) =>
          m.name.toLowerCase().includes(query) ||
          m.id.toLowerCase().includes(query) ||
          m.description.toLowerCase().includes(query),
      )
    : cachedModules;

  const statsList = $('stats-services');
  const detailList = $('modules-detail');
  statsList.innerHTML = '';
  detailList.innerHTML = '';

  for (const mod of filtered) {
    statsList.appendChild(renderServiceRow(mod));
    detailList.appendChild(renderServiceRow(mod));
  }
}

function populateHomeModuleSelect(selectedId) {
  const select = $('home-module-id');
  select.innerHTML = '';

  const uiModules = cachedModules.filter((mod) => Boolean(mod.uiEntry));
  const selectedModule = uiModules.find((mod) => mod.id === selectedId);
  if (!selectedModule) {
    const option = document.createElement('option');
    option.value = selectedId;
    option.textContent = `${selectedId} (unavailable)`;
    option.disabled = true;
    select.appendChild(option);
  }

  for (const mod of uiModules) {
    const option = document.createElement('option');
    option.value = mod.id;
    option.textContent =
      mod.status === 'running'
        ? mod.navLabel || mod.name
        : `${mod.navLabel || mod.name} (${mod.status})`;
    option.disabled = mod.status !== 'running' && mod.id !== selectedId;
    select.appendChild(option);
  }
  select.value = selectedId;
}

async function loadSettings() {
  const status = $('settings-status');
  status.textContent = 'Loading…';
  try {
    const response = await fetch('/api/settings');
    if (!response.ok) throw new Error('Could not load settings');
    const { settings } = await response.json();
    homeModuleId = settings.HOME_MODULE_ID || 'media-player';
    populateHomeModuleSelect(homeModuleId);
    $('files-max-upload-mb').value = settings.FILES_MAX_UPLOAD_MB;
    status.textContent = '';
  } catch (err) {
    status.textContent =
      err instanceof Error ? err.message : 'Could not load settings';
    status.className = 'settings-status error';
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const input = $('files-max-upload-mb');
  const homeSelect = $('home-module-id');
  const saveButton = $('settings-save');
  const status = $('settings-status');
  const value = Number(input.value);

  if (!Number.isSafeInteger(value) || value <= 0) {
    status.textContent = 'Enter a positive whole number.';
    status.className = 'settings-status error';
    return;
  }

  saveButton.disabled = true;
  status.textContent = 'Saving…';
  status.className = 'muted';
  try {
    const response = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        FILES_MAX_UPLOAD_MB: value,
        HOME_MODULE_ID: homeSelect.value,
      }),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || 'Could not save settings');
    input.value = result.settings.FILES_MAX_UPLOAD_MB;
    homeModuleId = result.settings.HOME_MODULE_ID;
    populateHomeModuleSelect(homeModuleId);
    status.textContent = 'Changes saved and applied.';
    if (currentView === 'home') await setActiveView('home');
    status.className = 'settings-status success';
  } catch (err) {
    status.textContent =
      err instanceof Error ? err.message : 'Could not save settings';
    status.className = 'settings-status error';
  } finally {
    saveButton.disabled = false;
  }
}

async function logout() {
  const button = $('logout-btn');
  button.disabled = true;
  button.querySelector('span').textContent = 'Signing out…';

  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error('Logout failed');
    window.location.replace('/login.html');
  } catch {
    button.disabled = false;
    button.querySelector('span').textContent = 'Sign out';
    $('conn-badge').textContent = 'Sign out failed';
    $('conn-badge').className = 'status-pill err';
  }
}

async function refreshAll() {
  try {
    const [sysRes, modRes] = await Promise.all([
      fetch('/api/system'),
      fetch('/api/modules'),
    ]);
    const sys = await sysRes.json();
    const { modules } = await modRes.json();
    cachedModules = modules;

    $('conn-badge').textContent = 'Connected';
    $('conn-badge').className = 'status-pill ok';

    $('workspace-host').textContent = sys.hostname;
    $('device-meta').textContent =
      `${sys.platform} (${sys.arch}) · ${sys.nodeVersion}`;
    $('stats-subtitle').textContent =
      `${sys.hostname} · ${sys.platform} ${sys.arch} · up ${formatUptime(sys.uptimeSeconds)}`;

    $('cpu-value').textContent = `${sys.cpu.estimatedLoadPercent}%`;
    $('cpu-bar').style.width = `${sys.cpu.estimatedLoadPercent}%`;
    $('cpu-pill').textContent = `${sys.cpu.cores} cores`;
    $('cpu-sub').textContent = sys.cpu.model;

    const usedGb = formatBytesGB(sys.memory.usedBytes);
    const totalGb = formatBytesGB(sys.memory.totalBytes);
    const freeGb = formatBytesGB(sys.memory.freeBytes);
    $('mem-value').textContent = `${usedGb} / ${totalGb} GB`;
    $('mem-bar').style.width = `${sys.memory.usedPercent}%`;
    $('mem-pill').textContent = `${sys.memory.usedPercent}%`;
    $('mem-sub').textContent = `${freeGb} GB free`;

    const storageUsedGb = formatBytesGB(sys.storage.usedBytes);
    const storageTotalGb = formatBytesGB(sys.storage.totalBytes);
    const storageAvailableGb = formatBytesGB(sys.storage.availableBytes);
    $('storage-value').textContent = `${storageUsedGb} / ${storageTotalGb} GB`;
    $('storage-bar').style.width = `${sys.storage.usedPercent}%`;
    $('storage-pill').textContent = `${sys.storage.usedPercent}%`;
    $('storage-sub').textContent = `${storageAvailableGb} GB available`;

    if (sys.battery.available && sys.battery.percentage !== null) {
      $('bat-value').textContent = `${sys.battery.percentage}%`;
      $('bat-bar').style.width = `${sys.battery.percentage}%`;
      $('bat-pill').textContent = sys.battery.status ?? 'Battery';
      $('bat-sub').textContent =
        sys.battery.temperatureC !== null
          ? `Temp ${sys.battery.temperatureC}°C`
          : 'Termux battery';
    } else {
      $('bat-value').textContent = 'N/A';
      $('bat-bar').style.width = '0%';
      $('bat-pill').textContent = 'AC / N/A';
      $('bat-sub').textContent = sys.isTermux
        ? 'Install termux-api for battery telemetry'
        : 'Termux battery API unavailable';
    }

    $('uptime-value').textContent = formatUptime(sys.uptimeSeconds);
    $('runtime-pill').textContent = sys.isTermux ? 'Termux' : sys.platform;
    $('runtime-sub').textContent = `Node ${sys.nodeVersion}`;

    const port = window.location.port || 8800;
    $('reach-port').textContent = `Port ${port}`;

    const reachBox = $('reach-box');
    reachBox.innerHTML = '';
    if (sys.network.length === 0) {
      const tile = document.createElement('div');
      tile.className = 'ip-tile';
      tile.innerHTML = `<span class="ip-iface">local</span><span class="ip-addr">localhost:${port}</span>`;
      reachBox.appendChild(tile);
    } else {
      for (const net of sys.network) {
        const tile = document.createElement('div');
        tile.className = 'ip-tile';

        const iface = document.createElement('span');
        iface.className = 'ip-iface';
        iface.textContent = net.interfaceName;

        const addr = document.createElement('span');
        addr.className = 'ip-addr';
        addr.textContent = net.address;

        tile.appendChild(iface);
        tile.appendChild(addr);
        reachBox.appendChild(tile);
      }
    }

    const runningCount = modules.filter((m) => m.status === 'running').length;
    const hasIssues = modules.some((m) => m.status === 'error');
    const banner = $('status-banner');
    banner.classList.toggle('warn', hasIssues);
    $('banner-text').textContent = hasIssues
      ? `Some services need attention · ${runningCount} of ${modules.length} running`
      : `${runningCount} of ${modules.length} services running`;

    renderDynamicNav(modules);
    renderModulesList();
  } catch {
    $('conn-badge').textContent = 'Disconnected';
    $('conn-badge').className = 'status-pill err';
  }
}

document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => setActiveView(btn.dataset.view));
});

$('view-all-modules-btn').addEventListener('click', () =>
  setActiveView('modules'),
);
$('service-filter').addEventListener('input', renderModulesList);
$('refresh-btn').addEventListener('click', refreshAll);
$('logout-btn').addEventListener('click', logout);
$('settings-form').addEventListener('submit', saveSettings);

void refreshAll()
  .then(loadSettings)
  .then(() => setActiveView('home'));
setInterval(refreshAll, 5000);
