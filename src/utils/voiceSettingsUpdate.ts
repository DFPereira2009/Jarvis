export interface VoiceSettingsUpdateResult {
  ok: boolean;
  error?: string;
  voiceSettings?: unknown;
}

export async function submitVoiceSettingsPatch(
  patch: Record<string, unknown>,
  deps: {
    fetchFn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    onRefresh?: () => Promise<unknown>;
    onRefreshConfig?: () => Promise<unknown>;
  }
): Promise<VoiceSettingsUpdateResult> {
  try {
    const resp = await deps.fetchFn('/api/settings/voice', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const payload = (await resp.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
    if (!resp.ok) {
      return {
        ok: false,
        error:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : `Falha ao guardar definições de voz (HTTP ${resp.status}).`,
      };
    }
    if (deps.onRefresh) await deps.onRefresh();
    if (deps.onRefreshConfig) await deps.onRefreshConfig();
    return { ok: true, voiceSettings: payload };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro de rede ao guardar definições de voz.',
    };
  }
}
