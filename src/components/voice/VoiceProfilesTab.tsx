import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  Info,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import type { OpenJarvisState } from '../../shared/types';
import {
  DEFAULT_AUDIO_PROCESSING,
  type VoiceAudioProcessingConfig,
} from '../../shared/voiceAudioDsp';
import type { VoiceProfile } from '../../shared/voiceProfiles';
import { apiFetch } from '../../utils/apiClient';

interface VoiceProfilesTabProps {
  state: OpenJarvisState;
  onRefreshState?: () => Promise<void>;
}

interface ProfileFormState {
  name: string;
  description: string;
  rate: number;
  volume: number;
  expressiveness: number;
  stability: number;
  noiseScale: number;
  noiseWidth: number;
  sentenceSilence: number;
  audioProcessing: VoiceAudioProcessingConfig;
}

function toFormState(p: VoiceProfile): ProfileFormState {
  return {
    name: p.name,
    description: p.description ?? '',
    rate: p.rate,
    volume: p.volume,
    expressiveness: p.expressiveness,
    stability: p.stability,
    noiseScale: p.noiseScale,
    noiseWidth: p.noiseWidth,
    sentenceSilence: p.sentenceSilence,
    audioProcessing: { ...DEFAULT_AUDIO_PROCESSING, ...p.audioProcessing },
  };
}

export function VoiceProfilesTab({ state, onRefreshState }: VoiceProfilesTabProps) {
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [usage, setUsage] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const [selectedId, setSelectedId] = useState<string>('preset-natural');
  const [form, setForm] = useState<ProfileFormState | null>(null);
  const [previewPhrase, setPreviewPhrase] = useState(
    'Olá, sou um agente do Jarvis. Este é um teste real do perfil vocal selecionado.'
  );
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);
  const [applyAgents, setApplyAgents] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const loadProfiles = useCallback(async () => {
    const resp = await apiFetch('/api/voice/profiles');
    if (!resp.ok) return;
    const json = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      profiles?: VoiceProfile[];
      usage?: Record<string, Array<{ id: string; name: string }>>;
    };
    if (json.ok && Array.isArray(json.profiles)) {
      setProfiles(json.profiles);
      setUsage(json.usage ?? {});
      const current = json.profiles.find((p) => p.id === selectedId) ?? json.profiles[0];
      if (current) {
        setSelectedId(current.id);
        setForm(toFormState(current));
      }
    }
  }, [selectedId]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
  }, []);

  const selectedProfile = profiles.find((p) => p.id === selectedId) ?? null;
  const isBuiltin = Boolean(selectedProfile?.isBuiltin);

  const handleSelect = (p: VoiceProfile) => {
    setSelectedId(p.id);
    setForm(toFormState(p));
    setConfirmDelete(false);
    setMessage(null);
  };

  const handleDuplicate = async (source: VoiceProfile) => {
    setSaving(true);
    setMessage(null);
    try {
      const resp = await apiFetch('/api/voice/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...toFormState(source),
          name: `${source.name} (Cópia)`,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        profile?: VoiceProfile;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.profile) {
        setMessage({ text: json.error || 'Falha ao duplicar perfil.', tone: 'rose' });
        return;
      }
      setSelectedId(json.profile.id);
      await loadProfiles();
      await onRefreshState?.();
      setMessage({ text: `Perfil "${json.profile.name}" criado.`, tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateBlank = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const resp = await apiFetch('/api/voice/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Perfil Personalizado',
          description: 'Configuração vocal independente.',
          rate: 1.15,
          volume: 1.0,
          expressiveness: 0.55,
          stability: 0.55,
          noiseScale: 0.667,
          noiseWidth: 0.8,
          sentenceSilence: 0.2,
          audioProcessing: { ...DEFAULT_AUDIO_PROCESSING },
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; profile?: VoiceProfile; error?: string };
      if (!resp.ok || !json.ok || !json.profile) {
        setMessage({ text: json.error || 'Falha ao criar perfil.', tone: 'rose' });
        return;
      }
      setSelectedId(json.profile.id);
      await loadProfiles();
      await onRefreshState?.();
      setMessage({ text: 'Novo perfil criado. Ajuste os parâmetros e guarde.', tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!selectedProfile || !form || isBuiltin) return;
    setSaving(true);
    setMessage(null);
    try {
      const resp = await apiFetch(`/api/voice/profiles/${encodeURIComponent(selectedProfile.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Falha ao guardar perfil.', tone: 'rose' });
        return;
      }
      await loadProfiles();
      await onRefreshState?.();
      setMessage({ text: 'Perfil vocal guardado.', tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (confirmAgentsInUse = false) => {
    if (!selectedProfile || isBuiltin) return;
    const resp = await apiFetch(`/api/voice/profiles/${encodeURIComponent(selectedProfile.id)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmAgentsInUse }),
    });
    const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (resp.status === 409) {
      setConfirmDelete(true);
      setMessage({ text: json.error || 'Perfil em uso por agentes.', tone: 'amber' });
      return;
    }
    if (!resp.ok || !json.ok) {
      setMessage({ text: json.error || 'Falha ao eliminar perfil.', tone: 'rose' });
      return;
    }
    setConfirmDelete(false);
    setSelectedId('preset-natural');
    await loadProfiles();
    await onRefreshState?.();
    setMessage({ text: 'Perfil eliminado.', tone: 'ok' });
  };

  const handlePreview = async () => {
    if (!form) return;
    audioRef.current?.pause();
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPreviewing(true);
    setMessage(null);
    try {
      const resp = await apiFetch('/api/voice/tts/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: previewPhrase.trim() || 'Teste de voz do Jarvis.',
          engineId: state.voiceSettings.ttsEngine,
          modelId: state.voiceSettings.ttsModelId,
          language: state.voiceSettings.language,
          rate: form.rate,
          volume: form.volume,
          expressiveness: form.expressiveness,
          noiseScale: form.noiseScale,
          noiseWidth: form.noiseWidth,
          sentenceSilence: form.sentenceSilence,
          audioProcessing: form.audioProcessing,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: 'audio' | 'renderer';
        audioBase64?: string;
        mimeType?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Não foi possível sintetizar pré-visualização.', tone: 'rose' });
        return;
      }
      if (json.mode === 'renderer') {
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(previewPhrase);
          u.lang = state.voiceSettings.language;
          u.rate = form.rate;
          u.volume = form.volume;
          window.speechSynthesis.speak(u);
          setMessage({ text: 'Pré-escuta reproduzida via Web Speech (DSP WAV requer Piper/eSpeak/Chatterbox).', tone: 'amber' });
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
        await audio.play();
        setMessage({ text: 'A reproduzir síntese real do perfil vocal.', tone: 'ok' });
      }
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Erro na pré-escuta.', tone: 'rose' });
    } finally {
      setPreviewing(false);
    }
  };

  const handleApplyToAgents = async () => {
    if (!selectedProfile || applyAgents.length === 0) return;
    setSaving(true);
    try {
      for (const agentId of applyAgents) {
        await apiFetch(`/api/voice/agents/${encodeURIComponent(agentId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profileId: selectedProfile.id }),
        });
      }
      setApplyAgents([]);
      await loadProfiles();
      await onRefreshState?.();
      setMessage({ text: `Perfil "${selectedProfile.name}" aplicado aos agentes selecionados.`, tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const setDsp = <K extends keyof VoiceAudioProcessingConfig>(key: K, value: VoiceAudioProcessingConfig[K]) => {
    setForm((prev) =>
      prev ? { ...prev, audioProcessing: { ...prev.audioProcessing, [key]: value } } : prev
    );
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
      {/* List */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-4 space-y-3 h-fit">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">Perfis &amp; Presets</h3>
          <button
            type="button"
            onClick={() => void handleCreateBlank()}
            disabled={saving}
            className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
          >
            <Plus className="h-3 w-3" /> Novo
          </button>
        </div>

        <div className="space-y-1.5">
          {profiles.map((p) => {
            const count = usage[p.id]?.length ?? 0;
            const active = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelect(p)}
                className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                  active
                    ? 'border-cyan-400/50 bg-cyan-500/15 text-slate-100'
                    : 'border-slate-800 bg-[#06090F] text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{p.name}</span>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {p.isBuiltin ? 'Preset' : 'Custom'}
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] text-slate-500 truncate">
                  {p.rate.toFixed(2)}× · pitch {p.audioProcessing.pitchSemitones >= 0 ? `+${p.audioProcessing.pitchSemitones}` : p.audioProcessing.pitchSemitones} st
                  {count > 0 ? ` · ${count} agente${count > 1 ? 's' : ''}` : ''}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Editor */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        {form && selectedProfile ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {selectedProfile.name}{' '}
                  <span className="text-xs font-normal text-slate-400">
                    ({isBuiltin ? 'preset integrado' : 'personalizado'})
                  </span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">{selectedProfile.description}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDuplicate(selectedProfile)}
                  disabled={saving}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-400/50"
                >
                  <Copy className="h-3 w-3" /> Duplicar
                </button>
                {!isBuiltin && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleSave()}
                      disabled={saving}
                      className="inline-flex items-center gap-1 rounded bg-cyan-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                    >
                      <Save className="h-3 w-3" /> Guardar
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3 w-3" /> Eliminar
                    </button>
                  </>
                )}
              </div>
            </div>

            {message && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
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

            {confirmDelete && !isBuiltin && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
                <span>
                  Eliminar <strong>{selectedProfile.name}</strong>?
                  {(usage[selectedProfile.id]?.length ?? 0) > 0 &&
                    ` Os agentes associados (${usage[selectedProfile.id].map((a) => a.name).join(', ')}) voltarão a usar o perfil padrão.`}
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDelete(true)}
                    className="rounded bg-rose-500 px-2.5 py-1 font-semibold text-slate-950"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded border border-slate-600 px-2 py-1"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {!isBuiltin && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Nome</span>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </label>
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Descrição</span>
                  <input
                    type="text"
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </label>
              </div>
            )}

            {/* Native Piper parameters */}
            <div className="rounded-lg border border-slate-800 bg-[#06090F] p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-200">
                Parâmetros nativos do motor Piper
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs text-slate-400">
                <label className="space-y-1">
                  <span>Velocidade ({form.rate.toFixed(2)}× · length_scale {(1 / form.rate).toFixed(2)})</span>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    disabled={isBuiltin}
                    value={form.rate}
                    onChange={(e) => setForm({ ...form, rate: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>Volume ({Math.round(form.volume * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={isBuiltin}
                    value={form.volume}
                    onChange={(e) => setForm({ ...form, volume: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>Pausa entre frases ({form.sentenceSilence.toFixed(2)} s)</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    disabled={isBuiltin}
                    value={form.sentenceSilence}
                    onChange={(e) => setForm({ ...form, sentenceSilence: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>Noise scale / expressividade ({form.noiseScale.toFixed(3)})</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1.2}
                    step={0.01}
                    disabled={isBuiltin}
                    value={form.noiseScale}
                    onChange={(e) => setForm({ ...form, noiseScale: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>Noise width / cadência ({form.noiseWidth.toFixed(3)})</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1.5}
                    step={0.01}
                    disabled={isBuiltin}
                    value={form.noiseWidth}
                    onChange={(e) => setForm({ ...form, noiseWidth: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
              </div>
            </div>

            {/* Offline PCM WAV DSP */}
            <div className="rounded-lg border border-slate-800 bg-[#06090F] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  Processamento de áudio offline (PCM WAV DSP)
                </span>
                <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    disabled={isBuiltin}
                    checked={form.audioProcessing.enabled}
                    onChange={(e) => setDsp('enabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  Ativar DSP
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs text-slate-400">
                <label className="space-y-1">
                  <span>Tom / Pitch WSOLA ({form.audioProcessing.pitchSemitones >= 0 ? `+${form.audioProcessing.pitchSemitones}` : form.audioProcessing.pitchSemitones} st)</span>
                  <input
                    type="range"
                    min={-6}
                    max={6}
                    step={0.5}
                    disabled={isBuiltin || !form.audioProcessing.enabled}
                    value={form.audioProcessing.pitchSemitones}
                    onChange={(e) => setDsp('pitchSemitones', Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>EQ Graves 220 Hz ({form.audioProcessing.lowGainDb} dB)</span>
                  <input
                    type="range"
                    min={-10}
                    max={10}
                    step={0.5}
                    disabled={isBuiltin || !form.audioProcessing.enabled}
                    value={form.audioProcessing.lowGainDb}
                    onChange={(e) => setDsp('lowGainDb', Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>EQ Agudos 3,2 kHz ({form.audioProcessing.highGainDb} dB)</span>
                  <input
                    type="range"
                    min={-10}
                    max={10}
                    step={0.5}
                    disabled={isBuiltin || !form.audioProcessing.enabled}
                    value={form.audioProcessing.highGainDb}
                    onChange={(e) => setDsp('highGainDb', Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
                <label className="space-y-1">
                  <span>Efeito robótico ({Math.round(form.audioProcessing.roboticAmount * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={isBuiltin || !form.audioProcessing.enabled}
                    value={form.audioProcessing.roboticAmount}
                    onChange={(e) => setDsp('roboticAmount', Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </label>
              </div>
              <p className="flex items-start gap-1.5 text-[10px] text-slate-500">
                <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
                <span>
                  O Piper não altera nativamente timbre nem género vocal. O pitch shift WSOLA preserva a duração da frase,
                  combinado com EQ e modulação robótica opcional. <strong>Deslocação de formantes não está implementada</strong> nesta versão.
                </span>
              </p>
            </div>

            {/* Preview */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={previewPhrase}
                  onChange={(e) => setPreviewPhrase(e.target.value)}
                  className="flex-1 min-w-[220px] rounded-lg border border-slate-700 bg-[#06090F] px-3 py-1.5 text-xs text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handlePreview()}
                  disabled={previewing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Play className="h-3.5 w-3.5" />
                  {previewing ? 'A sintetizar…' : 'Pré-escutar'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    audioRef.current?.pause();
                    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300"
                >
                  <Square className="h-3 w-3" /> Parar
                </button>
              </div>
            </div>

            {/* Apply to multiple agents */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                  <Users className="h-3.5 w-3.5 text-cyan-400" />
                  Aplicar este perfil a agentes
                </span>
                <button
                  type="button"
                  onClick={() => void handleApplyToAgents()}
                  disabled={applyAgents.length === 0 || saving}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] text-cyan-200 disabled:opacity-40"
                >
                  Aplicar ({applyAgents.length})
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {state.agents.map((a) => {
                  const checked = applyAgents.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() =>
                        setApplyAgents((prev) =>
                          prev.includes(a.id) ? prev.filter((id) => id !== a.id) : [...prev, a.id]
                        )
                      }
                      className={`rounded border px-2 py-1 text-[10px] ${
                        checked
                          ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-100'
                          : 'border-slate-800 bg-[#06090F] text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      {a.name}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}
