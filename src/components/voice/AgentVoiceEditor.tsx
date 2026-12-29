import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  Play,
  RotateCcw,
  Save,
  Square,
  Volume2,
} from 'lucide-react';
import type { OpenJarvisState } from '../../shared/types';
import type { TtsEngineId } from '../../shared/voiceCatalog';
import type { AgentVoiceConfig, VoiceProfile } from '../../shared/voiceProfiles';
import { apiFetch } from '../../utils/apiClient';

interface AgentVoiceEditorProps {
  agentId: string;
  agentName: string;
  state: OpenJarvisState;
  compact?: boolean;
  onUpdated?: () => Promise<void> | void;
}

interface VoiceModelOption {
  id: string;
  name: string;
  engineId: string;
  kind: 'stt' | 'tts';
  installed: boolean;
  numSpeakers?: number;
}

export function AgentVoiceEditor({
  agentId,
  agentName,
  state,
  compact = false,
  onUpdated,
}: AgentVoiceEditorProps) {
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [models, setModels] = useState<VoiceModelOption[]>([]);
  const [speakers, setSpeakers] = useState<Record<string, number>>({});
  const [numSpeakers, setNumSpeakers] = useState(1);

  const [ttsEngine, setTtsEngine] = useState<TtsEngineId | ''>('');
  const [modelId, setModelId] = useState('');
  const [profileId, setProfileId] = useState('');
  const [speakerId, setSpeakerId] = useState<string>('');
  const [overrideRate, setOverrideRate] = useState<string>('');
  const [fallbackEngineId, setFallbackEngineId] = useState<TtsEngineId | ''>('');
  const [fallbackModelId, setFallbackModelId] = useState('');
  const [copyFromAgentId, setCopyFromAgentId] = useState('');

  const [testPhrase, setTestPhrase] = useState(`Olá, eu sou ${agentName}. Esta é a minha identidade vocal no Jarvis.`);
  const [abProfileId, setAbProfileId] = useState('preset-grave');
  const [abRate, setAbRate] = useState('');
  const [saving, setSaving] = useState(false);
  const [playingSlot, setPlayingSlot] = useState<'A' | 'B' | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const loadContext = useCallback(async () => {
    try {
      const [agentsResp, modelsResp] = await Promise.all([
        apiFetch('/api/voice/agents'),
        apiFetch('/api/voice/models'),
      ]);
      if (agentsResp.ok) {
        const json = (await agentsResp.json().catch(() => ({}))) as {
          ok?: boolean;
          configs?: Record<string, AgentVoiceConfig>;
          profiles?: VoiceProfile[];
        };
        if (Array.isArray(json.profiles)) setProfiles(json.profiles);
        const cfg = json.configs?.[agentId];
        setTtsEngine(cfg?.ttsEngine ?? '');
        setModelId(cfg?.modelId ?? '');
        setProfileId(cfg?.profileId ?? '');
        setSpeakerId(cfg?.speakerId !== undefined && cfg?.speakerId !== null ? String(cfg.speakerId) : '');
        setOverrideRate(cfg?.overrides?.rate !== undefined ? String(cfg.overrides.rate) : '');
        setFallbackEngineId(cfg?.fallbackEngineId ?? '');
        setFallbackModelId(cfg?.fallbackModelId ?? '');
      }
      if (modelsResp.ok) {
        const mJson = (await modelsResp.json().catch(() => ({}))) as {
          models?: VoiceModelOption[];
        };
        setModels((mJson.models ?? []).filter((m) => m.kind === 'tts'));
      }
    } catch {
      // Keep UI calm on transient fetch error
    }
  }, [agentId]);

  useEffect(() => {
    setTestPhrase(`Olá, eu sou ${agentName}. Esta é a minha identidade vocal no Jarvis.`);
    setMessage(null);
    void loadContext();
  }, [agentId, agentName, loadContext]);

  useEffect(() => {
    const activeModel = modelId || state.voiceSettings.ttsModelId;
    if (!activeModel || (ttsEngine && ttsEngine !== 'piper')) {
      setSpeakers({});
      setNumSpeakers(1);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const resp = await apiFetch(`/api/voice/models/${encodeURIComponent(activeModel)}/details`);
        if (!resp.ok || cancelled) return;
        const json = (await resp.json().catch(() => ({}))) as {
          details?: { metadata?: { numSpeakers?: number; speakerIdMap?: Record<string, number> } | null } | null;
        };
        if (cancelled) return;
        setNumSpeakers(json.details?.metadata?.numSpeakers ?? 1);
        setSpeakers(json.details?.metadata?.speakerIdMap ?? {});
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [modelId, ttsEngine, state.voiceSettings.ttsModelId]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
  }, []);

  const stopAudio = () => {
    audioRef.current?.pause();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setPlayingSlot(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const payload: Record<string, unknown> = {
        ttsEngine: ttsEngine || undefined,
        modelId: modelId || null,
        profileId: profileId || null,
        speakerId: speakerId.trim() !== '' ? Number(speakerId) : null,
        fallbackEngineId: fallbackEngineId || undefined,
        fallbackModelId: fallbackModelId || null,
      };
      if (overrideRate.trim() !== '') {
        const r = Number(overrideRate);
        if (Number.isFinite(r)) payload.overrides = { rate: r };
      } else {
        payload.overrides = null;
      }

      const resp = await apiFetch(`/api/voice/agents/${encodeURIComponent(agentId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        effective?: { warning?: string | null };
      };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Falha ao guardar configuração de voz.', tone: 'rose' });
        return;
      }
      setMessage({
        text: json.effective?.warning || `Voz independente guardada para ${agentName}.`,
        tone: json.effective?.warning ? 'amber' : 'ok',
      });
      await onUpdated?.();
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const resp = await apiFetch(`/api/voice/agents/${encodeURIComponent(agentId)}`, {
        method: 'DELETE',
      });
      if (resp.ok) {
        await loadContext();
        await onUpdated?.();
        setMessage({ text: `${agentName} voltou às definições globais de voz.`, tone: 'ok' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCopyFromAgent = async () => {
    if (!copyFromAgentId) return;
    const src = state.agentVoiceConfigs?.[copyFromAgentId];
    if (!src) {
      setMessage({ text: 'O agente de origem ainda utiliza apenas as definições globais.', tone: 'amber' });
      return;
    }
    setTtsEngine(src.ttsEngine ?? '');
    setModelId(src.modelId ?? '');
    setProfileId(src.profileId ?? '');
    setSpeakerId(src.speakerId !== undefined && src.speakerId !== null ? String(src.speakerId) : '');
    setOverrideRate(src.overrides?.rate !== undefined ? String(src.overrides.rate) : '');
    setFallbackEngineId(src.fallbackEngineId ?? '');
    setFallbackModelId(src.fallbackModelId ?? '');
    setMessage({ text: 'Configuração copiada. Clique em "Guardar" para confirmar.', tone: 'ok' });
  };

  const synthesizeSlot = async (slot: 'A' | 'B') => {
    stopAudio();
    setPlayingSlot(slot);
    setMessage(null);
    try {
      const body: Record<string, unknown> = {
        text: testPhrase.trim() || `Teste de voz para ${agentName}.`,
        agentId,
        ...(slot === 'A'
          ? {
              ...(ttsEngine ? { engineId: ttsEngine } : {}),
              ...(modelId ? { modelId } : {}),
              ...(profileId ? { profileId } : {}),
              ...(speakerId.trim() !== '' ? { speakerId: Number(speakerId) } : {}),
              ...(overrideRate.trim() !== '' ? { rate: Number(overrideRate) } : {}),
            }
          : {
              ...(abProfileId ? { profileId: abProfileId } : {}),
              ...(abRate.trim() !== '' ? { rate: Number(abRate) } : {}),
            }),
      };
      const resp = await apiFetch('/api/voice/tts/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: 'audio' | 'renderer';
        audioBase64?: string;
        mimeType?: string;
        warning?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || `Falha ao testar amostra ${slot}.`, tone: 'rose' });
        setPlayingSlot(null);
        return;
      }
      if (json.mode === 'renderer') {
        if ('speechSynthesis' in window) {
          const u = new SpeechSynthesisUtterance(testPhrase);
          u.lang = state.voiceSettings.language;
          u.onend = () => setPlayingSlot(null);
          window.speechSynthesis.speak(u);
          setMessage({
            text: json.warning || `Amostra ${slot} reproduzida via Web Speech.`,
            tone: json.warning ? 'amber' : 'ok',
          });
        } else {
          setPlayingSlot(null);
        }
        return;
      }
      if (json.audioBase64) {
        const bin = Uint8Array.from(atob(json.audioBase64), (c) => c.charCodeAt(0));
        const blob = new Blob([bin], { type: json.mimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => setPlayingSlot(null);
        await audio.play();
        setMessage({
          text: json.warning || `A reproduzir amostra ${slot} (síntese real).`,
          tone: json.warning ? 'amber' : 'ok',
        });
      } else {
        setPlayingSlot(null);
      }
    } catch (err) {
      setPlayingSlot(null);
      setMessage({ text: err instanceof Error ? err.message : 'Erro ao sintetizar.', tone: 'rose' });
    }
  };

  const compatibleModels = models.filter((m) =>
    !ttsEngine ? m.engineId === 'piper' || m.engineId === 'chatterbox-local' : m.engineId === ttsEngine
  );
  const otherAgents = state.agents.filter((a) => a.id !== agentId);

  return (
    <div className={`space-y-3 ${compact ? '' : 'rounded-xl border border-slate-800/80 bg-[#0B111C] p-5'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Volume2 className="h-3.5 w-3.5 text-cyan-400" />
          <span>Voz &amp; Personalidade Vocal ({agentName})</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-500"
          >
            <RotateCcw className="h-3 w-3" /> Restaurar globais
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded bg-cyan-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <Save className="h-3 w-3" /> Guardar voz
          </button>
        </div>
      </div>

      {message && (
        <div
          className={`rounded border px-2.5 py-1.5 text-[11px] ${
            message.tone === 'ok'
              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
              : message.tone === 'amber'
                ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Motor TTS</span>
          <select
            value={ttsEngine}
            onChange={(e) => setTtsEngine(e.target.value as TtsEngineId | '')}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">Usar motor global ({state.voiceSettings.ttsEngine})</option>
            <option value="piper">Piper (local neural)</option>
            <option value="chatterbox-local">Chatterbox local</option>
            <option value="espeak">eSpeak-NG</option>
            <option value="web-speech">Web Speech / SAPI</option>
          </select>
        </label>

        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Modelo de voz (partilhável)</span>
          <select
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">Modelo global ({state.voiceSettings.ttsModelId || 'padrão'})</option>
            {compatibleModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} {m.installed ? '✓' : '(não instalado)'}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Perfil vocal</span>
          <select
            value={profileId}
            onChange={(e) => setProfileId(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">Sem perfil (usar valores globais)</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.isBuiltin ? '(Preset)' : '(Custom)'}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Ajuste rápido de velocidade (override)</span>
          <input
            type="number"
            min={0.5}
            max={2.0}
            step={0.05}
            placeholder="Usar do perfil"
            value={overrideRate}
            onChange={(e) => setOverrideRate(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-100"
          />
        </label>

        {numSpeakers > 1 && (
          <label className="block space-y-1 text-[11px] text-slate-400">
            <span>Speaker ID (modelo multi-speaker: {numSpeakers})</span>
            {Object.keys(speakers).length > 0 ? (
              <select
                value={speakerId}
                onChange={(e) => setSpeakerId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              >
                <option value="">Speaker padrão (0)</option>
                {Object.entries(speakers).map(([name, idx]) => (
                  <option key={idx} value={String(idx)}>
                    #{idx} · {name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="number"
                min={0}
                max={Math.max(0, numSpeakers - 1)}
                value={speakerId}
                onChange={(e) => setSpeakerId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-100"
              />
            )}
          </label>
        )}

        <label className="block space-y-1 text-[11px] text-slate-400">
          <span>Fallback (se modelo indisponível)</span>
          <select
            value={fallbackEngineId}
            onChange={(e) => setFallbackEngineId(e.target.value as TtsEngineId | '')}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">Web Speech / SAPI (padrão)</option>
            <option value="espeak">eSpeak-NG</option>
            <option value="piper">Outro modelo Piper</option>
          </select>
        </label>
      </div>

      {/* Copy from another agent */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <select
          value={copyFromAgentId}
          onChange={(e) => setCopyFromAgentId(e.target.value)}
          aria-label="Copiar perfil de outro agente"
          className="flex-1 min-w-[180px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200"
        >
          <option value="">Copiar voz de outro agente…</option>
          {otherAgents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!copyFromAgentId}
          onClick={() => void handleCopyFromAgent()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 disabled:opacity-40"
        >
          <Copy className="h-3 w-3" /> Copiar
        </button>
      </div>

      {/* Real synthesis preview + A/B compare */}
      <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
        <input
          type="text"
          value={testPhrase}
          onChange={(e) => setTestPhrase(e.target.value)}
          placeholder="Frase de teste real…"
          className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void synthesizeSlot('A')}
            className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
          >
            <Play className="h-3 w-3" /> Testar voz (A)
          </button>
          <select
            value={abProfileId}
            onChange={(e) => setAbProfileId(e.target.value)}
            aria-label="Perfil para comparação B"
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                B: {p.name}
              </option>
            ))}
          </select>
          <input
            type="number"
            min={0.5}
            max={2.0}
            step={0.05}
            placeholder="vel. B"
            value={abRate}
            onChange={(e) => setAbRate(e.target.value)}
            className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
          />
          <button
            type="button"
            onClick={() => void synthesizeSlot('B')}
            className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/20"
          >
            <Play className="h-3 w-3" /> Comparar (B)
          </button>
          {playingSlot && (
            <button
              type="button"
              onClick={stopAudio}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300"
            >
              <Square className="h-3 w-3" /> Parar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
