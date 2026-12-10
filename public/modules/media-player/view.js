let activeContainer = null;
let activeMediaPlayers = [];

function titleFromFilename(name) {
  return name.replace(/\.[^.]+$/, '');
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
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
  const libraryView = q('#audio-library-view');
  const folderView = q('#audio-folder-view');
  const folderList = q('#audio-folders');
  const trackList = q('#audio-tracks');
  const libraryEmpty = q('#audio-library-empty');
  const folderEmpty = q('#audio-folder-empty');
  const folderCover = q('#audio-folder-cover');
  const folderCoverFallback = q('#audio-folder-cover-fallback');
  const playerPanel = q('.audio-player-panel');
  const audioPlayer = q('#audio-player');
  const videoPlayer = q('#video-player');
  const mediaPlayers = [audioPlayer, videoPlayer];
  activeMediaPlayers = mediaPlayers;

  let mediaFolders = [];
  let selectedFolder = null;
  let visibleTracks = [];
  let playbackQueue = [];
  let currentTrackPath = null;
  let requestVersion = 0;

  function isMounted() {
    return activeContainer === container;
  }

  function coverImageUrl(coverPath) {
    return `${apiBase}/cover?path=${encodeURIComponent(coverPath)}`;
  }

  function setCoverImage(image, fallback, coverPath) {
    image.classList.add('hidden');
    image.removeAttribute('src');
    fallback.classList.remove('hidden');
    image.dataset.coverPath = coverPath ?? '';
    if (!coverPath) return;
    fallback.classList.add('hidden');

    image.addEventListener(
      'load',
      () => {
        if (image.dataset.coverPath !== coverPath) return;
        image.classList.remove('hidden');
        fallback.classList.add('hidden');
      },
      { once: true },
    );
    image.addEventListener(
      'error',
      () => {
        if (image.dataset.coverPath !== coverPath) return;
        image.classList.add('hidden');
        fallback.classList.remove('hidden');
      },
      { once: true },
    );
    image.src = coverImageUrl(coverPath);
  }

  function showLibraryView() {
    selectedFolder = null;
    visibleTracks = [];
    libraryView.classList.remove('hidden');
    folderView.classList.add('hidden');
  }

  function showFolderView(folder) {
    selectedFolder = folder;
    libraryView.classList.add('hidden');
    folderView.classList.remove('hidden');
    q('#audio-folder-title').textContent = folder.name;
    q('#audio-folder-path').textContent = folder.path || 'File Share root';
    setCoverImage(folderCover, folderCoverFallback, folder.coverPath);
  }

  function renderLibrary(statusMessage = '') {
    folderList.innerHTML = '';
    libraryEmpty.classList.toggle('hidden', mediaFolders.length > 0);
    libraryEmpty.textContent = 'No folders with playable media were found.';

    for (const folder of mediaFolders) {
      const button = document.createElement('button');
      button.className = 'audio-folder';
      button.type = 'button';

      const art = document.createElement('span');
      art.className = 'audio-folder-art';
      art.setAttribute('aria-hidden', 'true');
      const image = document.createElement('img');
      image.className = 'hidden';
      image.alt = '';
      const fallback = document.createElement('span');
      fallback.className = 'audio-folder-icon';
      fallback.textContent = '📁';
      art.append(image, fallback);
      setCoverImage(image, fallback, folder.coverPath);

      const info = document.createElement('span');
      info.className = 'audio-folder-info';
      const nameRow = document.createElement('span');
      nameRow.className = 'audio-folder-name-row';
      const name = document.createElement('span');
      name.className = 'service-title';
      name.textContent = folder.name;
      const mediaType = document.createElement('span');
      mediaType.className = 'audio-folder-media-type';
      if (folder.audioCount && folder.videoCount) {
        mediaType.textContent = '♫ + ▶';
        mediaType.setAttribute('aria-label', 'Music and video');
        mediaType.title = 'Music and video';
      } else if (folder.videoCount) {
        mediaType.textContent = '▶';
        mediaType.setAttribute('aria-label', 'Video only');
        mediaType.title = 'Video only';
      } else {
        mediaType.textContent = '♫';
        mediaType.setAttribute('aria-label', 'Music only');
        mediaType.title = 'Music only';
      }
      nameRow.append(name, mediaType);
      const parent = document.createElement('span');
      parent.className = 'muted widget-meta audio-folder-path';
      parent.textContent = folder.parentPath || 'File Share root';
      const counts = document.createElement('span');
      counts.className = 'muted widget-meta audio-folder-counts';
      const mediaTypes = [];
      if (folder.audioCount)
        mediaTypes.push(pluralize(folder.audioCount, 'audio item'));
      if (folder.videoCount)
        mediaTypes.push(pluralize(folder.videoCount, 'video item'));
      counts.textContent = mediaTypes.join(' · ');
      info.append(nameRow, parent, counts);
      button.append(art, info);
      button.addEventListener('click', () => void loadFolder(folder));
      folderList.appendChild(button);
    }

    q('#audio-meta').textContent =
      statusMessage || pluralize(mediaFolders.length, 'media folder');
  }

  function findTrackRow(trackPath) {
    return [...trackList.querySelectorAll('.audio-track')].find(
      (row) => row.dataset.path === trackPath,
    );
  }

  function startTrack(track, row = findTrackRow(track.path)) {
    currentTrackPath = track.path;
    trackList
      .querySelectorAll('.audio-track')
      .forEach((item) => item.classList.remove('playing'));
    row?.classList.add('playing');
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

  function selectTrack(track, row) {
    playbackQueue = [...visibleTracks];
    startTrack(track, row);
  }

  function playNext() {
    const index = playbackQueue.findIndex(
      (track) => track.path === currentTrackPath,
    );
    if (index < 0 || index + 1 >= playbackQueue.length) return;
    const nextTrack = playbackQueue[index + 1];
    const nextRow = findTrackRow(nextTrack.path);
    startTrack(nextTrack, nextRow);
    nextRow?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderTracks() {
    trackList.innerHTML = '';
    folderEmpty.classList.toggle('hidden', visibleTracks.length > 0);
    folderEmpty.textContent = 'No playable media files remain in this folder.';

    visibleTracks.forEach((track, index) => {
      const row = document.createElement('button');
      row.className = 'audio-track';
      row.type = 'button';
      row.dataset.path = track.path;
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
      row.addEventListener('click', () => selectTrack(track, row));
      trackList.appendChild(row);
    });
  }

  async function loadLibrary(statusMessage = '') {
    const version = ++requestVersion;
    showLibraryView();
    folderList.innerHTML = '';
    libraryEmpty.classList.add('hidden');
    q('#audio-meta').textContent = 'Discovering media folders…';

    try {
      const res = await fetch(`${apiBase}/library`);
      if (!res.ok) throw new Error('Unable to discover media folders');
      const data = await res.json();
      if (!isMounted() || version !== requestVersion) return;
      mediaFolders = data.folders ?? [];
      renderLibrary(statusMessage);
    } catch (error) {
      if (!isMounted() || version !== requestVersion) return;
      mediaFolders = [];
      folderList.innerHTML = '';
      q('#audio-meta').textContent =
        error instanceof Error ? error.message : 'Unable to load media';
      libraryEmpty.textContent = 'The File Share media library is unavailable.';
      libraryEmpty.classList.remove('hidden');
    }
  }

  async function loadFolder(folder) {
    const version = ++requestVersion;
    showFolderView(folder);
    visibleTracks = [];
    trackList.innerHTML = '';
    folderEmpty.classList.add('hidden');
    q('#audio-meta').textContent = `Opening ${folder.name}…`;

    try {
      const res = await fetch(
        `${apiBase}?path=${encodeURIComponent(folder.path)}`,
      );
      if (!res.ok) {
        const error = new Error('Unable to open media folder');
        error.status = res.status;
        throw error;
      }
      const data = await res.json();
      if (!isMounted() || version !== requestVersion) return;
      const updatedFolder = {
        ...folder,
        coverPath: data.coverPath ?? null,
      };
      selectedFolder = updatedFolder;
      const folderIndex = mediaFolders.findIndex(
        (item) => item.path === updatedFolder.path,
      );
      if (folderIndex >= 0) mediaFolders[folderIndex] = updatedFolder;
      setCoverImage(folderCover, folderCoverFallback, updatedFolder.coverPath);
      visibleTracks = data.tracks ?? [];
      renderTracks();
      q('#audio-meta').textContent =
        `${pluralize(visibleTracks.length, 'item')} · ${folder.path || 'File Share root'}`;
    } catch (error) {
      if (!isMounted() || version !== requestVersion) return;
      if (error instanceof Error && error.status === 404) {
        await loadLibrary('That media folder is no longer available.');
        return;
      }
      q('#audio-meta').textContent =
        error instanceof Error ? error.message : 'Unable to load media';
      folderEmpty.textContent = 'This media folder is unavailable.';
      folderEmpty.classList.remove('hidden');
    }
  }

  mediaPlayers.forEach((player) => {
    player.addEventListener('ended', () => {
      if (q('#audio-autoplay').checked) playNext();
    });
  });
  q('#audio-back-btn').addEventListener('click', () => {
    requestVersion++;
    showLibraryView();
    renderLibrary();
  });
  q('#audio-refresh-btn').addEventListener('click', () => {
    if (selectedFolder) void loadFolder(selectedFolder);
    else void loadLibrary();
  });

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
