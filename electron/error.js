(function initErrorScreen() {
  const detailEl = document.getElementById('error-detail');
  const retryBtn = document.getElementById('retry-btn');
  const folderBtn = document.getElementById('folder-btn');
  const quitBtn = document.getElementById('quit-btn');
  const bridge = window.jarvisDesktop;

  function renderStatus(snapshot) {
    if (!detailEl || !snapshot) return;
    const message = snapshot.error || snapshot.detail || 'Unknown startup error.';
    const logs = Array.isArray(snapshot.logs) && snapshot.logs.length > 0
      ? `\n\nRecent logs:\n${snapshot.logs.slice(-8).join('\n')}`
      : '';
    detailEl.textContent = `${message}${logs}`;
  }

  if (!bridge) {
    if (detailEl) {
      detailEl.textContent = 'Desktop preload bridge is unavailable.';
    }
    return;
  }

  bridge.getStartupStatus().then(renderStatus).catch(() => {});
  bridge.onStartupStatus(renderStatus);

  retryBtn?.addEventListener('click', async () => {
    retryBtn.disabled = true;
    retryBtn.textContent = 'Restarting…';
    try {
      const res = await bridge.retryStartup();
      if (!res?.ok && detailEl && res?.error) {
        detailEl.textContent = res.error;
      }
    } catch (err) {
      if (detailEl) {
        detailEl.textContent = err instanceof Error ? err.message : String(err);
      }
    } finally {
      retryBtn.disabled = false;
      retryBtn.textContent = 'Retry Startup';
    }
  });

  folderBtn?.addEventListener('click', () => {
    bridge.openDataFolder().catch(() => {});
  });

  quitBtn?.addEventListener('click', () => {
    bridge.quitApp().catch(() => {});
  });
})();
