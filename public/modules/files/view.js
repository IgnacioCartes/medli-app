function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

let activeContainer = null;

export async function mount(container, ctx) {
  activeContainer = container;
  const apiBase = ctx?.apiBase ?? '/api/modules/files';
  let currentPath = '';

  const htmlRes = await fetch('/modules/files/view.html');
  if (!htmlRes.ok) {
    container.innerHTML =
      '<div class="widget-card muted">Failed to load Files view.</div>';
    return;
  }
  container.innerHTML = await htmlRes.text();
  const q = (selector) => container.querySelector(selector);
  const pathQuery = () => `path=${encodeURIComponent(currentPath)}`;

  function renderBreadcrumbs() {
    const breadcrumbs = q('#files-breadcrumbs');
    breadcrumbs.innerHTML = '';
    const segments = currentPath ? currentPath.split('/') : [];
    const addCrumb = (label, pathValue, isCurrent) => {
      const button = document.createElement('button');
      button.className = 'files-breadcrumb';
      button.textContent = label;
      button.disabled = isCurrent;
      button.onclick = () => {
        currentPath = pathValue;
        void refreshFiles();
      };
      breadcrumbs.appendChild(button);
    };
    addCrumb('Files', '', segments.length === 0);
    segments.forEach((segment, index) => {
      const separator = document.createElement('span');
      separator.className = 'muted';
      separator.textContent = '/';
      breadcrumbs.appendChild(separator);
      addCrumb(
        segment,
        segments.slice(0, index + 1).join('/'),
        index === segments.length - 1,
      );
    });
  }

  async function refreshFiles() {
    const listEl = q('#files-list');
    const metaEl = q('#files-meta');
    if (!listEl || !metaEl) return;
    renderBreadcrumbs();

    try {
      const res = await fetch(`${apiBase}?${pathQuery()}`);
      if (!res.ok) {
        metaEl.textContent = 'Unable to open this folder';
        listEl.innerHTML =
          '<div class="empty-state muted">This folder is unavailable.</div>';
        return;
      }

      const data = await res.json();
      const entries = data.entries ?? data.files ?? [];
      const fileCount = entries.filter(
        (entry) => entry.type !== 'folder',
      ).length;
      const folderCount = entries.filter(
        (entry) => entry.type === 'folder',
      ).length;
      metaEl.textContent = `${folderCount} folder${folderCount === 1 ? '' : 's'} · ${fileCount} file${fileCount === 1 ? '' : 's'} · ${formatBytes(data.totalBytes)} in this folder`;
      const maxMb = Math.round((data.maxUploadBytes || 0) / (1024 * 1024));
      if (maxMb > 0) {
        q('#dropzone-sub').textContent =
          `Max ${maxMb} MB per file · uploads go to the current folder`;
      }

      listEl.innerHTML = '';
      if (entries.length === 0) {
        listEl.innerHTML =
          '<div class="empty-state muted">This folder is empty. Add a folder or drop files above.</div>';
        return;
      }

      for (const entry of entries) {
        const isFolder = entry.type === 'folder';
        const row = document.createElement('div');
        row.className = 'service-row file-row';

        const nameCol = document.createElement('div');
        nameCol.className = 'service-name-col';
        const title = document.createElement(isFolder ? 'button' : 'div');
        title.className = isFolder
          ? 'service-title folder-link'
          : 'service-title';
        title.textContent = `${isFolder ? '📁 ' : ''}${entry.name}`;
        if (isFolder) {
          title.onclick = () => {
            currentPath = currentPath
              ? `${currentPath}/${entry.name}`
              : entry.name;
            void refreshFiles();
          };
        }
        nameCol.appendChild(title);

        const sizeCol = document.createElement('div');
        sizeCol.className = 'muted file-meta-cell';
        sizeCol.textContent = isFolder ? 'Folder' : formatBytes(entry.size);

        const modCol = document.createElement('div');
        modCol.className = 'muted file-meta-cell';
        modCol.textContent = new Date(entry.modifiedAt).toLocaleString();

        const actions = document.createElement('div');
        actions.className = 'service-actions';
        if (!isFolder) {
          const dlLink = document.createElement('a');
          dlLink.className = 'btn';
          dlLink.href = `${apiBase}/download/${encodeURIComponent(entry.name)}?${pathQuery()}`;
          dlLink.download = entry.name;
          dlLink.textContent = 'Download';
          actions.appendChild(dlLink);

          const renameBtn = document.createElement('button');
          renameBtn.className = 'btn';
          renameBtn.textContent = 'Rename';
          renameBtn.onclick = async () => {
            const name = window.prompt('New file name', entry.name);
            if (!name || name === entry.name) return;
            const res = await fetch(
              `${apiBase}/${encodeURIComponent(entry.name)}`,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, path: currentPath }),
              },
            );
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              window.alert(data.error || `Unable to rename ${entry.name}`);
            }
            await refreshFiles();
          };
          actions.appendChild(renameBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.className = 'btn danger';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
          const res = await fetch(
            `${apiBase}/${encodeURIComponent(entry.name)}?${pathQuery()}`,
            { method: 'DELETE' },
          );
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            window.alert(data.error || `Unable to delete ${entry.name}`);
          }
          await refreshFiles();
        };
        actions.appendChild(delBtn);

        row.appendChild(nameCol);
        row.appendChild(sizeCol);
        row.appendChild(modCol);
        row.appendChild(actions);
        listEl.appendChild(row);
      }
    } catch {
      metaEl.textContent = 'Unable to load shared files';
    }
  }

  function uploadSingleFile(file) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(
        'POST',
        `${apiBase}/upload?name=${encodeURIComponent(file.name)}&${pathQuery()}`,
      );
      xhr.setRequestHeader(
        'Content-Type',
        file.type || 'application/octet-stream',
      );
      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.round((ev.loaded / ev.total) * 100);
        q('#upload-percent').textContent = `${pct}%`;
        q('#upload-progress-bar').style.width = `${pct}%`;
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else {
          let msg = `Upload failed (${xhr.status})`;
          try {
            msg = JSON.parse(xhr.responseText).error || msg;
          } catch {
            // Keep the status-based message.
          }
          reject(new Error(msg));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      xhr.send(file);
    });
  }

  async function handleFileUpload(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    const statusBox = q('#upload-status');
    statusBox.classList.remove('hidden');
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      q('#upload-label').textContent =
        `Uploading ${file.name} (${i + 1}/${files.length})...`;
      q('#upload-percent').textContent = '0%';
      q('#upload-progress-bar').style.width = '0%';
      try {
        await uploadSingleFile(file);
      } catch (err) {
        q('#upload-label').textContent =
          err instanceof Error ? err.message : 'Upload failed';
        await refreshFiles();
        return;
      }
    }
    statusBox.classList.add('hidden');
    await refreshFiles();
  }

  const dropzone = q('#file-dropzone');
  const fileInput = q('#file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    void handleFileUpload(fileInput.files);
    fileInput.value = '';
  });
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () =>
    dropzone.classList.remove('dragover'),
  );
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer?.files) void handleFileUpload(e.dataTransfer.files);
  });
  q('#new-folder-btn').addEventListener('click', async () => {
    const name = window.prompt('Folder name');
    if (!name) return;
    const res = await fetch(`${apiBase}/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, path: currentPath }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.alert(data.error || 'Unable to create folder');
    }
    await refreshFiles();
  });
  q('#files-refresh-btn').addEventListener('click', () => void refreshFiles());

  await refreshFiles();
}

export function unmount() {
  if (activeContainer) {
    activeContainer.innerHTML = '';
    activeContainer = null;
  }
}
