import express, { type Request, type Response } from 'express';
import type {
  BuildPlateObject,
  CatalogProviderId,
  CatalogSearchQuery,
  SlicingSettings,
  SupportedSlicerEngineId,
} from '../../src/shared/printStudioTypes';
import { evaluatePermission, type AuthorizationPrincipal } from '../security/permissions';
import type { ExecutionControlManager } from '../security/execution-control';
import type { LocalStore } from '../store';
import type { ParametricPartKind } from './geometry';
import type { PrintStudioManager } from './manager';

export interface StudioAuthenticatedRequest extends Request {
  jarvisAuth?: {
    principal: AuthorizationPrincipal;
    sessionId: string;
    authMethod: 'session' | 'device-token' | 'localhost-desktop';
  };
}

export interface PrintStudioRouterDeps {
  manager: PrintStudioManager;
  store: LocalStore;
  executionControl: ExecutionControlManager;
  isExternalAuthorized: () => boolean;
}

function isOwnerOrDesktop(req: StudioAuthenticatedRequest, res: Response): boolean {
  if (req.jarvisAuth?.principal.role === 'device') {
    res.status(403).json({
      error: 'Only the desktop owner session can perform this 3D Print Studio action.',
    });
    return false;
  }
  return true;
}

function buildPrincipalFromReq(req: StudioAuthenticatedRequest): AuthorizationPrincipal {
  return (
    req.jarvisAuth?.principal ?? {
      role: 'desktop',
      id: 'desktop-owner',
      label: 'Desktop Owner',
    }
  );
}

const VALID_PARAMETRIC_KINDS = new Set<ParametricPartKind>([
  'cube_20mm',
  'bed_test_grid',
  'overhang_bridge',
  'cylinder_tower',
]);

export function createPrintStudioRouter(deps: PrintStudioRouterDeps): express.Router {
  const router = express.Router();
  const { manager, store, executionControl, isExternalAuthorized } = deps;

  router.get('/overview', async (_req, res) => {
    try {
      const overview = await manager.getOverview();
      res.json(overview);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load Print Studio overview.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Catalog Providers & Search
  // ---------------------------------------------------------------------------

  router.get('/catalog/providers', (_req, res) => {
    res.json({ providers: manager.getCatalogProviders() });
  });

  router.post('/catalog/keys', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const { provider, apiKey } = (req.body ?? {}) as {
      provider?: CatalogProviderId;
      apiKey?: string;
    };
    if (!provider) {
      res.status(400).json({ error: 'Provider id is required.' });
      return;
    }
    try {
      const providers = manager.setCatalogApiKey(provider, String(apiKey ?? ''));
      res.json({ ok: true, providers });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save API key.' });
    }
  });

  router.post('/catalog/search', async (req, res) => {
    const query = (req.body ?? {}) as CatalogSearchQuery;
    if (!query || typeof query.query !== 'string' || !query.query.trim()) {
      res.status(400).json({ error: 'Enter a search query.' });
      return;
    }
    try {
      const result = await manager.searchCatalog(query);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Catalog search failed.' });
    }
  });

  router.post('/catalog/download', async (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      provider?: CatalogProviderId;
      downloadUrl?: string;
      filename?: string;
      title?: string;
      sourceUrl?: string;
      creator?: string;
      license?: string;
      categories?: string[];
    };
    if (!body.provider || !body.downloadUrl || !body.filename) {
      res.status(400).json({ error: 'provider, downloadUrl, and filename are required.' });
      return;
    }
    try {
      const asset = await manager.importCatalogFile({
        provider: body.provider,
        downloadUrl: body.downloadUrl,
        filename: body.filename,
        title: body.title,
        sourceUrl: body.sourceUrl,
        creator: body.creator,
        license: body.license,
        categories: body.categories,
      });
      res.status(201).json({ asset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Catalog download failed.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Local Model Import & Management
  // ---------------------------------------------------------------------------

  router.post(
    '/models/import',
    express.raw({ type: 'application/octet-stream', limit: '52mb' }),
    (req: StudioAuthenticatedRequest, res) => {
      if (!isOwnerOrDesktop(req, res)) return;
      try {
        let buffer: Buffer;
        let filename = '';
        let name: string | undefined;

        if (Buffer.isBuffer(req.body)) {
          buffer = req.body;
          const headerName = req.header('x-filename');
          filename = headerName ? decodeURIComponent(headerName) : 'model.stl';
          const customTitle = req.header('x-model-name');
          if (customTitle) name = decodeURIComponent(customTitle);
        } else {
          const payload = (req.body ?? {}) as {
            filename?: string;
            base64?: string;
            name?: string;
          };
          filename = String(payload.filename ?? '');
          name = payload.name;
          if (!payload.base64) {
            res.status(400).json({ error: 'Upload binary file or base64 payload.' });
            return;
          }
          buffer = Buffer.from(payload.base64, 'base64');
        }

        const asset = manager.importModelBuffer({
          buffer,
          filename,
          name,
          sourceType: 'upload',
        });
        res.status(201).json({ asset });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Model import failed.' });
      }
    }
  );

  router.post('/models/parametric', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const kind = String((req.body as { kind?: string } | undefined)?.kind ?? '') as ParametricPartKind;
    if (!VALID_PARAMETRIC_KINDS.has(kind)) {
      res.status(400).json({ error: 'Unknown parametric calibration part kind.' });
      return;
    }
    try {
      const asset = manager.createParametricModel(kind);
      res.status(201).json({ asset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to generate model.' });
    }
  });

  router.get('/models/:id/file', (req, res) => {
    const loaded = manager.getModelFile(req.params.id);
    if (!loaded) {
      res.status(404).json({ error: 'Model file not found.' });
      return;
    }
    const contentType =
      loaded.asset.format === 'gcode' ? 'text/plain; charset=utf-8' : 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${loaded.asset.originalFilename.replace(/"/g, '')}"`
    );
    res.send(loaded.buffer);
  });

  router.get('/models/:id/preview', (req, res) => {
    try {
      const preview = manager.getGcodeModelPreview(req.params.id);
      if (!preview) {
        res.status(404).json({ error: 'G-code preview unavailable for this model.' });
        return;
      }
      res.json({ preview });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse G-code.' });
    }
  });

  router.delete('/models/:id', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const deleted = manager.deleteModel(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Model not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Printer Hardware & Material Profiles
  // ---------------------------------------------------------------------------

  router.post('/profiles/printers', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const profile = manager.upsertPrinterProfile(req.body);
      res.status(201).json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid printer profile.' });
    }
  });

  router.post('/profiles/printers/:id/duplicate', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const name = (req.body as { name?: string } | undefined)?.name;
      const profile = manager.duplicatePrinterProfile(req.params.id, name);
      res.status(201).json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to duplicate profile.' });
    }
  });

  router.delete('/profiles/printers/:id', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const ok = manager.deletePrinterProfile(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Printer profile not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cannot delete profile.' });
    }
  });

  router.post('/profiles/materials', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const profile = manager.upsertMaterialProfile(req.body);
      res.status(201).json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid material profile.' });
    }
  });

  router.post('/profiles/materials/:id/duplicate', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const name = (req.body as { name?: string } | undefined)?.name;
      const profile = manager.duplicateMaterialProfile(req.params.id, name);
      res.status(201).json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to duplicate material.' });
    }
  });

  router.delete('/profiles/materials/:id', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const ok = manager.deleteMaterialProfile(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Material profile not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cannot delete material.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Print Studio Projects
  // ---------------------------------------------------------------------------

  router.post('/projects', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const project = manager.createProject((req.body ?? {}) as Parameters<PrintStudioManager['createProject']>[0]);
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create project.' });
    }
  });

  router.put('/projects/:id', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const project = manager.updateProject(req.params.id, req.body ?? {});
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update project.' });
    }
  });

  router.post('/projects/:id/duplicate', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const name = (req.body as { name?: string } | undefined)?.name;
      const project = manager.duplicateProject(req.params.id, name);
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to duplicate project.' });
    }
  });

  router.delete('/projects/:id', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    try {
      const ok = manager.deleteProject(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete project.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Slicing Pipeline
  // ---------------------------------------------------------------------------

  router.post('/slicer/config', async (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      prusaslicer?: string | null;
      orcaslicer?: string | null;
    };
    try {
      const engines = await manager.setSlicerPaths(body);
      res.json({ engines });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid slicer executable path.' });
    }
  });

  router.post('/slicer/jobs', async (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      projectId?: string | null;
      jobName?: string;
      engineId?: SupportedSlicerEngineId;
      printerHardwareProfileId?: string;
      materialProfileId?: string;
      settings?: SlicingSettings;
      objects?: BuildPlateObject[];
    };
    if (
      !body.printerHardwareProfileId ||
      !body.materialProfileId ||
      !body.settings ||
      !Array.isArray(body.objects)
    ) {
      res.status(400).json({
        error: 'printerHardwareProfileId, materialProfileId, settings, and objects are required.',
      });
      return;
    }

    try {
      const job = await manager.startSliceJob({
        projectId: body.projectId,
        jobName: body.jobName,
        engineId: body.engineId,
        printerHardwareProfileId: body.printerHardwareProfileId,
        materialProfileId: body.materialProfileId,
        settings: body.settings,
        objects: body.objects,
        waitForExit: false,
      });
      const status = job.status === 'engine_unavailable' ? 200 : 202;
      res.status(status).json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start slice job.' });
    }
  });

  router.get('/slicer/jobs/:id', (req, res) => {
    const job = manager.getSliceJob(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Slice job not found.' });
      return;
    }
    res.json({ job });
  });

  router.post('/slicer/jobs/:id/cancel', (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const job = manager.cancelSliceJob(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Slice job not found.' });
      return;
    }
    res.json({ job });
  });

  router.get('/slicer/jobs/:id/preview', (req, res) => {
    const preview = manager.getSliceJobPreview(req.params.id);
    if (!preview) {
      res.status(404).json({ error: 'G-code toolpath preview is not available for this job.' });
      return;
    }
    res.json({ preview });
  });

  router.get('/slicer/jobs/:id/gcode', (req, res) => {
    const file = manager.getSliceJobGcode(req.params.id);
    if (!file) {
      res.status(404).json({ error: 'Generated G-code file not found.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename.replace(/"/g, '')}"`
    );
    res.send(file.buffer);
  });

  // ---------------------------------------------------------------------------
  // Printer Compatibility Preflight & Confirmation-Gated Dispatch
  // ---------------------------------------------------------------------------

  router.post('/preflight', (req, res) => {
    const body = (req.body ?? {}) as {
      printerId?: string;
      sliceJobId?: string;
      modelAssetId?: string;
    };
    if (!body.printerId) {
      res.status(400).json({ error: 'printerId is required.' });
      return;
    }
    try {
      const preflight = manager.evaluateDispatchPreflight({
        printerId: body.printerId,
        sliceJobId: body.sliceJobId,
        modelAssetId: body.modelAssetId,
      });
      res.json({ preflight });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Preflight failed.' });
    }
  });

  router.post('/dispatch', async (req: StudioAuthenticatedRequest, res) => {
    if (!isOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      printerId?: string;
      sliceJobId?: string;
      modelAssetId?: string;
      confirmed?: boolean;
      startAfterUpload?: boolean;
    };
    if (!body.printerId) {
      res.status(400).json({ error: 'printerId is required.' });
      return;
    }

    const perm = evaluatePermission({
      action: 'printer_command',
      principal: buildPrincipalFromReq(req),
      permissionRules: store.getState().permissionRules,
      emergencyStop: executionControl.isLocked(),
      externalIntegrationsAuthorized: isExternalAuthorized(),
      hasExplicitApproval: Boolean(body.confirmed),
    });
    if (!perm.allowed && perm.code !== 'APPROVAL_REQUIRED') {
      res.status(perm.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403).json({
        allowed: false,
        code: perm.code,
        requiredLevel: perm.requiredLevel,
        reason: perm.reason,
      });
      return;
    }

    try {
      const outcome = await manager.dispatchToPrinter({
        printerId: body.printerId,
        sliceJobId: body.sliceJobId,
        modelAssetId: body.modelAssetId,
        confirmed: Boolean(body.confirmed),
        startAfterUpload: Boolean(body.startAfterUpload),
      });
      const auth = outcome.result;
      const statusCode = auth.allowed
        ? 200
        : auth.code === 'EMERGENCY_STOP'
          ? 423
          : auth.code === 'UNSUPPORTED_CAPABILITY'
            ? 501
            : auth.code === 'UPSTREAM_ERROR'
              ? 502
              : auth.code === 'INVALID_FILENAME' || auth.code === 'INVALID_COMMAND'
                ? 400
                : 403;
      res.status(statusCode).json(outcome);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Dispatch failed.' });
    }
  });

  return router;
}
