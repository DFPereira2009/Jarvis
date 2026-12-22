import { GENERATED_BUILD_INFO } from './build-info.generated';

export interface BuildMetadata {
  version: string;
  buildId: string;
  builtAt: string;
  gitSha: string | null;
  runtimeMode?: 'production' | 'development';
}

export interface BackendHealthInfo {
  ok: boolean;
  status: string;
  app?: string;
  version?: string;
  buildId?: string;
  builtAt?: string;
  gitSha?: string | null;
  runtimeMode?: 'production' | 'development';
  pid?: number;
  uptimeSeconds?: number;
}

export interface BuildParityCheck {
  matched: boolean;
  status: 'matched' | 'mismatch' | 'unknown';
  reason: string | null;
}

export function getEmbeddedBuildInfo(): BuildMetadata {
  return {
    version: GENERATED_BUILD_INFO.version,
    buildId: GENERATED_BUILD_INFO.buildId,
    builtAt: GENERATED_BUILD_INFO.builtAt,
    gitSha: GENERATED_BUILD_INFO.gitSha,
  };
}

export function compareBuildParity(
  frontend: BuildMetadata,
  backend: Pick<BackendHealthInfo, 'version' | 'buildId' | 'builtAt'> | null | undefined
): BuildParityCheck {
  if (!backend || (!backend.version && !backend.buildId)) {
    return { matched: true, status: 'unknown', reason: null };
  }
  if (backend.version && frontend.version && backend.version !== frontend.version) {
    return {
      matched: false,
      status: 'mismatch',
      reason: `Version mismatch: frontend is v${frontend.version}, backend is v${backend.version}. Rebuild or reload Jarvis to align bundles.`,
    };
  }
  if (backend.buildId && frontend.buildId && backend.buildId !== frontend.buildId) {
    return {
      matched: false,
      status: 'mismatch',
      reason: `Bundle build mismatch: frontend (${frontend.buildId}) differs from running backend (${backend.buildId}). Hard-reload or rebuild both bundles.`,
    };
  }
  return { matched: true, status: 'matched', reason: null };
}
