import { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled || (typeof window !== 'undefined' && window.jarvisDesktop?.isDesktop)) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="flex items-center gap-1.5 rounded-xl border border-sky-300/35 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:border-sky-300/60 hover:bg-sky-500/25 whitespace-nowrap"
      >
        <Download className="h-3.5 w-3.5 text-sky-300" />
        <span>Install</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/50 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-300/40 whitespace-nowrap"
        >
          <Download className="h-3.5 w-3.5 text-sky-300" />
          <span>Install</span>
        </button>

        {showIOSGuide && (
          <div
            className="jarvis-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Install Jarvis on iOS"
          >
            <div className="glass-modal w-full max-w-sm p-6 text-slate-100">
              <h3 className="text-base font-semibold">Install Jarvis</h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-300">
                1. Tap the <strong>Share</strong> button in Safari.
                <br />
                2. Select <strong>Add to Home Screen</strong> to launch Jarvis standalone.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-xl bg-sky-400 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
