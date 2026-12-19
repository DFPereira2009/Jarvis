(function initLoadingScreen() {
  const statusEl = document.getElementById('status-text');
  const bridge = window.jarvisDesktop;
  if (!bridge || !statusEl) return;

  function applyStatus(payload) {
    if (payload && typeof payload.detail === 'string' && payload.detail.trim()) {
      statusEl.textContent = payload.detail;
    }
  }

  bridge.getStartupStatus().then(applyStatus).catch(() => {});
  bridge.onStartupStatus(applyStatus);
})();
