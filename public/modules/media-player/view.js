let activeContainer = null;
let activeMediaPlayers = [];

function titleFromFilename(name) {
  return name.replace(/\.[^.]+$/, '');
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function mount(container, ctx) {
  activeContainer = container;
  const apiBase = ctx?.apiBase ?? '/api/modules/media-player';
  const response = await fetch('/modules/media-player/view.html');
  if (!response.ok) {
    container.innerHTML =
      '<div class="widget-card muted">Failed to load Media Player view.</div>';
    return;
  }
  container.innerHTML = await response.text();

  const q = (selector) => container.querySelector(selector);
  const playerPanel = q('.audio-player-panel');
  const audioPlayer = q('#audio-player');
  const videoPlayer = q('#video-player');
  const mediaPlayers = [audioPlayer, videoPlayer];
  activeMediaPlayers = mediaPlayers;
  let currentPath = '';
  let tracks = [];
  let currentTrackPath = null;

  function renderBreadcrumbs() {
    const breadcrumbs = q('#audio-breadcrumbs');
    breadcrumbs.innerHTML = '';
    const segments = currentPath ? currentPath.split('/') : [];
    const add = (label, value, current) => {
      const button = document.createElement('button');
      button.className = 'files-breadcrumb';
      button.textContent = label;
      button.disabled = current;
      button.addEventListener('click', () => {
        currentPath = value;
        void loadLibrary();
      });
      breadcrumbs.appendChild(button);
    };
    add('Media', '', segments.length === 0);
    segments.forEach((segment, index) => {
      const separator = document.createElement('span');
      separator.className = 'muted';
      separator.textContent = '/';
      breadcrumbs.appendChild(separator);
      add(
        segment,
        segments.slice(0, index + 1).join('/'),
        index === segments.length - 1,
      );
    });
  }

  function playTrack(track, row) {
    currentTrackPath = track.path;
    container
      .querySelectorAll('.audio-track')
      .forEach((item) => item.classList.remove('playing'));
    row.classList.add('playing');
    q('#audio-current-title').textContent = titleFromFilename(track.name);
    q('#audio-current-folder').textContent = track.path.includes('/')
      ? track.path.slice(0, track.path.lastIndexOf('/'))
      : 'File Share root';

    const player = track.mediaType === 'video' ? videoPlayer : audioPlayer;
    const inactivePlayer = player === videoPlayer ? audioPlayer : videoPlayer;
    inactivePlayer.pause();
    inactivePlayer.removeAttribute('src');
    inactivePlayer.load();
    inactivePlayer.classList.add('hidden');

    player.classList.remove('hidden');
    playerPanel.classList.toggle('video-active', player === videoPlayer);
    player.src = `${apiBase}/stream?path=${encodeURIComponent(track.path)}`;
    void player.play().catch(() => {
      // The controls remain available if browser autoplay policy blocks playback.
    });
  }

  function playNext() {
    const index = tracks.findIndex((track) => track.path === currentTrackPath);
    if (index < 0 || index + 1 >= tracks.length) return;
    const nextRow = q('#audio-tracks').children[index + 1];
    playTrack(tracks[index + 1], nextRow);
    nextRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function loadLibrary() {
    renderBreadcrumbs();
    const meta = q('#audio-meta');
    const folderList = q('#audio-folders');
    const trackList = q('#audio-tracks');
    const empty = q('#audio-empty');
    folderList.innerHTML = '';
    trackList.innerHTML = '';
    empty.classList.add('hidden');

    try {
      const res = await fetch(
        `${apiBase}?path=${encodeURIComponent(currentPath)}`,
      );
      if (!res.ok) throw new Error('Unable to open media folder');
      const data = await res.json();
      tracks = data.tracks ?? [];
      const folders = data.folders ?? [];
      meta.textContent = `${folders.length} folder${folders.length === 1 ? '' : 's'} · ${tracks.length} item${tracks.length === 1 ? '' : 's'}`;

      for (const folder of folders) {
        const button = document.createElement('button');
        button.className = 'audio-folder';
        button.innerHTML = '<span aria-hidden="true">📁</span><span></span>';
        button.lastElementChild.textContent = folder;
        button.addEventListener('click', () => {
          currentPath = currentPath ? `${currentPath}/${folder}` : folder;
          void loadLibrary();
        });
        folderList.appendChild(button);
      }

      tracks.forEach((track, index) => {
        const row = document.createElement('button');
        row.className = 'audio-track';
        if (track.path === currentTrackPath) row.classList.add('playing');

        const number = document.createElement('span');
        number.className = 'audio-track-number';
        number.textContent = String(index + 1).padStart(2, '0');
        const info = document.createElement('span');
        info.className = 'audio-track-info';
        const title = document.createElement('span');
        title.className = 'service-title';
        title.textContent = titleFromFilename(track.name);
        const filename = document.createElement('span');
        filename.className = 'muted widget-meta';
        filename.textContent = track.name;
        info.append(title, filename);
        const size = document.createElement('span');
        size.className = 'muted audio-track-size';
        size.textContent = formatBytes(track.size);
        row.append(number, info, size);
        row.addEventListener('click', () => playTrack(track, row));
        trackList.appendChild(row);
      });

      if (folders.length === 0 && tracks.length === 0)
        empty.classList.remove('hidden');
    } catch (error) {
      meta.textContent =
        error instanceof Error ? error.message : 'Unable to load media';
      empty.textContent = 'The File Share media library is unavailable.';
      empty.classList.remove('hidden');
    }
  }

  mediaPlayers.forEach((player) => {
    player.addEventListener('ended', () => {
      if (q('#audio-autoplay').checked) playNext();
    });
  });
  q('#audio-refresh-btn').addEventListener('click', () => void loadLibrary());
  await loadLibrary();
}

export function unmount() {
  activeMediaPlayers.forEach((player) => {
    player.pause();
    player.removeAttribute('src');
    player.load();
  });
  activeMediaPlayers = [];
  if (activeContainer) {
    activeContainer.innerHTML = '';
    activeContainer = null;
  }
}
