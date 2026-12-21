import React, { useRef, useState } from 'react';
import { Eye, HardDrive, RefreshCw, UploadCloud } from 'lucide-react';
import type { ClientConfigSnapshot } from '../shared/configTypes';
import type { OpenJarvisState } from '../shared/types';
import { apiFetch } from '../utils/apiClient';

interface AiControlViewProps {
  state: OpenJarvisState;
  configSnapshot?: ClientConfigSnapshot | null;
  onRefresh: () => Promise<void>;
}

export function AiControlView({ state, configSnapshot, onRefresh }: AiControlViewProps) {
  const [ollamaUrl, setOllamaUrl] = useState(state.routingConfig.ollamaUrl);
  const [probeStatus, setProbeStatus] = useState<{
    reachable: boolean;
    message: string;
    models: string[];
  } | null>(null);
  const [probing, setProbing] = useState(false);

  const [visionPrompt, setVisionPrompt] = useState(
    'Identifica os elementos principais, texto visível (OCR) e recomendações práticas.'
  );
  const [visionResult, setVisionResult] = useState<string | null>(null);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const updateConfig = async (patch: Record<string, unknown>) => {
    await apiFetch('/api/models/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await onRefresh();
  };

  const probeOllama = async () => {
    setProbing(true);
    try {
      const resp = await apiFetch('/api/models/ollama/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: ollamaUrl }),
      });
      const data = (await resp.json()) as {
        reachable: boolean;
        endpoint: string;
        models: string[];
        error?: string;
      };
      setProbeStatus({
        reachable: data.reachable,
        message: data.reachable
          ? `Connected to Ollama at ${data.endpoint} (${data.models.length} model(s) discovered).`
          : data.error || 'Ollama not detected.',
        models: data.models ?? [],
      });
      await onRefresh();
    } finally {
      setProbing(false);
    }
  };

  const toggleLoad = async (id: string) => {
    await apiFetch(`/api/models/${encodeURIComponent(id)}/toggle-load`, { method: 'POST' });
    await onRefresh();
  };

  const markInstalled = async (id: string) => {
    await apiFetch(`/api/models/${encodeURIComponent(id)}/install`, { method: 'POST' });
    await onRefresh();
  };

  const handleVisionUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setAnalyzing(true);
      setVisionError(null);
      setVisionResult(null);
      try {
        const str = String(reader.result || '');
        const base64 = str.includes(',') ? str.split(',')[1] : str;
        const resp = await apiFetch('/api/vision/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: visionPrompt,
            imageBase64: base64,
            imageMimeType: file.type || 'image/png',
          }),
        });
        const data = (await resp.json()) as { text?: string; error?: string };
        if (!resp.ok || data.error) {
          setVisionError(data.error || 'Vision analysis failed.');
        } else {
          setVisionResult(data.text || '');
        }
      } finally {
        setAnalyzing(false);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const hw = state.routingConfig.hardwareProfile;
  const hwReport = configSnapshot?.hardware;
  const swReport = configSnapshot?.software;
  const allocatedVram = state.models
    .filter((m) => m.provider === 'ollama' && m.loaded)
    .reduce((sum, m) => sum + m.vramRequiredGb, 0);
  const hasVramBudget = hw.vramGb > 0;
  const vramBarPct = hasVramBudget ? Math.min(100, (allocatedVram / hw.vramGb) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
          AI Control Center
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Hardware-aware orchestration for {hw.os} · {hw.gpu} ({hasVramBudget ? `${hw.vramGb} GB VRAM` : 'System RAM / CPU'}) · {hw.ramGb} GB RAM · {hw.cpu}
        </p>
        {hwReport && (
          <p className="mt-1 text-xs text-sky-300/90">
            Recommendation ({hwReport.aiRecommendation.tier} tier ·{' '}
            {hwReport.aiRecommendation.preferredBackend.toUpperCase()}):{' '}
            {hwReport.aiRecommendation.summary}
          </p>
        )}
      </div>

      {/* Ollama Probe + Routing Policies */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Ollama Local Inference Engine
            </h2>
            <HardDrive className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={ollamaUrl}
              onChange={(e) => setOllamaUrl(e.target.value)}
              aria-label="Ollama endpoint URL"
              className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-xs text-slate-100"
            />
            <button
              type="button"
              onClick={() => void probeOllama()}
              disabled={probing}
              className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
              Probe Local Ollama
            </button>
          </div>
          {(probeStatus || swReport) && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                (probeStatus ? probeStatus.reachable : swReport?.ollama.serviceRunning)
                  ? 'border-emerald-500/40 bg-emerald-950/20 text-emerald-200'
                  : 'border-amber-500/40 bg-amber-950/20 text-amber-200'
              }`}
            >
              {probeStatus ? probeStatus.message : swReport?.ollama.guidance}
            </div>
          )}

          <div className="border-t border-slate-800/70 pt-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>VRAM Budget ({hw.gpu})</span>
              <span className="font-mono text-slate-200 tabular-nums">
                {hasVramBudget ? `${allocatedVram.toFixed(1)} / ${hw.vramGb} GB` : `CPU / ${hw.ramGb} GB RAM`}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-all ${
                  hasVramBudget && allocatedVram > hw.vramGb ? 'bg-rose-500' : 'bg-cyan-400'
                }`}
                style={{ width: `${vramBarPct}%` }}
              />
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Model Router Policies
          </h2>
          {[
            {
              key: 'preferLocal',
              label: '1. Prefer local Ollama models whenever available',
              checked: state.routingConfig.preferLocal,
            },
            {
              key: 'hardwareAwareRouting',
              label: '2. Fit local models strictly to detected GPU VRAM & system RAM',
              checked: state.routingConfig.hardwareAwareRouting,
            },
            {
              key: 'cloudEnabled',
              label: '3. Allow optional cloud fallback provider when configured',
              checked: state.routingConfig.cloudEnabled,
            },
            {
              key: 'requireSensitiveConsent',
              label: '4. Pause and request consent before sending sensitive data to cloud',
              checked: state.routingConfig.requireSensitiveConsent,
            },
            {
              key: 'explainSelection',
              label: '5. Show routing explanation on every assistant response',
              checked: state.routingConfig.explainSelection,
            },
          ].map((policy) => (
            <label
              key={policy.key}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-800/70 bg-[#06090F] px-3.5 py-2.5 text-xs text-slate-200"
            >
              <span>{policy.label}</span>
              <input
                type="checkbox"
                checked={policy.checked}
                onChange={(e) => void updateConfig({ [policy.key]: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
            </label>
          ))}
        </section>
      </div>

      {/* Model Catalog Table */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <div className="border-b border-slate-800/80 px-5 py-3.5">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Model Catalog & Hardware Fit
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800/80 text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Model</th>
                <th className="px-4 py-3 font-medium">Provider</th>
                <th className="px-4 py-3 font-medium text-right">VRAM</th>
                <th className="px-4 py-3 font-medium text-right">Context</th>
                <th className="px-4 py-3 font-medium">Hardware Fit</th>
                <th className="px-4 py-3 font-medium">Strengths</th>
                <th className="px-5 py-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {state.models.map((m) => {
                const fitsVram = hw.vramGb > 0 ? m.vramRequiredGb <= hw.vramGb : m.ramRequiredGb <= hw.ramGb * 0.65;
                const fits = m.provider === 'cloud' || fitsVram;
                return (
                  <tr key={m.id} className="hover:bg-slate-900/40">
                    <td className="px-5 py-3">
                      <div className="font-medium text-slate-100">{m.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{m.id}</div>
                    </td>
                    <td className="px-4 py-3 capitalize text-slate-300">{m.provider}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                      {m.provider === 'cloud' ? '0 GB' : `${m.vramRequiredGb} GB`}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                      {(m.contextLength / 1024).toFixed(0)}k
                    </td>
                    <td className={`px-4 py-3 font-medium ${fits ? 'text-emerald-300' : 'text-rose-400'}`}>
                      {m.provider === 'cloud'
                        ? 'Cloud'
                        : fits
                          ? hw.vramGb > 0
                            ? 'Optimal'
                            : 'CPU RAM Fit'
                          : 'Exceeds Budget'}
                    </td>
                    <td className="px-4 py-3 text-slate-400">{m.strengths.join(', ')}</td>
                    <td className="px-5 py-3 text-right">
                      {m.installed ? (
                        <button
                          type="button"
                          onClick={() => void toggleLoad(m.id)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                            m.loaded
                              ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                              : 'border border-slate-700 bg-slate-900 text-slate-200 hover:border-cyan-500/40'
                          }`}
                        >
                          {m.loaded ? 'Active · Unload' : 'Load'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void markInstalled(m.id)}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:border-cyan-500/40 whitespace-nowrap"
                        >
                          Stage Pull
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Vision & OCR Analyzer */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Vision & Screenshot Analyzer
            </h2>
            <p className="text-xs text-slate-400">
              Upload any screenshot or document image for OCR and visual understanding
            </p>
          </div>
          <Eye className="h-4 w-4 text-cyan-400" />
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={visionPrompt}
            onChange={(e) => setVisionPrompt(e.target.value)}
            aria-label="Vision prompt"
            className="flex-1 min-w-[240px] rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
          />
          <input ref={fileRef} type="file" accept="image/*" onChange={handleVisionUpload} className="hidden" />
          <button
            type="button"
            disabled={analyzing}
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800"
          >
            <UploadCloud className="h-4 w-4" />
            {analyzing ? 'Analyzing…' : 'Upload & Analyze'}
          </button>
        </div>
        {visionError && (
          <p className="rounded-lg border border-rose-500/40 bg-rose-950/20 p-3 text-xs text-rose-200">
            {visionError}
          </p>
        )}
        {visionResult && (
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-4 text-sm leading-relaxed text-slate-200 whitespace-pre-wrap">
            {visionResult}
          </div>
        )}
      </section>
    </div>
  );
}
