import crypto from 'node:crypto';
import path from 'node:path';
import type {
  ContentAsset,
  ContentAssetType,
  ContentProject,
  ContentPublishStatus,
  ContentStoreData,
  ContentTemplate,
  SeoAuditReport,
} from '../../src/shared/contentSeoTypes';
import { loadJsonSafe, writeJsonAtomic } from '../shared/safe-json-store';

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderMarkdownToSafeHtml(markdown: string, title: string): string {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const bodyParts: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('### ')) bodyParts.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) bodyParts.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    else if (line.startsWith('# ')) bodyParts.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    else if (line.startsWith('- ') || line.startsWith('* ')) bodyParts.push(`<li>${escapeHtml(line.slice(2))}</li>`);
    else bodyParts.push(`<p>${escapeHtml(line)}</p>`);
  }
  return `<!doctype html>
<html lang="pt">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body>
<article>
<h1>${escapeHtml(title)}</h1>
${bodyParts.join('\n')}
</article>
</body>
</html>`;
}

export function createDefaultContentTemplates(): ContentTemplate[] {
  return [
    {
      id: 'tpl-seo-article-pt',
      name: 'Artigo SEO Completo (PT)',
      type: 'article',
      language: 'pt-PT',
      description: 'Estrutura para artigos otimizados para leitura clara e intenção de pesquisa.',
      outline: ['Introdução direta', 'Contexto / Problema', 'Solução passo a passo', 'Exemplos práticos', 'Conclusão e próximos passos'],
      bodyTemplate: '## Introdução\n\n## Porque isto importa\n\n## Guia prático\n\n## Perguntas frequentes\n\n## Conclusão\n',
    },
    {
      id: 'tpl-product-desc-pt',
      name: 'Descrição de Produto (PT)',
      type: 'product_description',
      language: 'pt-PT',
      description: 'Benefícios, especificações verificadas e apelo à ação.',
      outline: ['Resumo de valor', 'Principais benefícios', 'Especificações técnicas', 'O que está incluído'],
      bodyTemplate: '## Resumo\n\n## Benefícios principais\n- \n- \n\n## Especificações\n- \n',
    },
    {
      id: 'tpl-seo-article-en',
      name: 'SEO Pillar Article (EN)',
      type: 'article',
      language: 'en',
      description: 'Clear long-form guide structure with verifiable sources.',
      outline: ['Key takeaway', 'Background', 'Step-by-step guide', 'Trade-offs & risks', 'Summary'],
      bodyTemplate: '## Overview\n\n## Key Points\n\n## Step-by-Step Guide\n\n## Summary\n',
    },
  ];
}

export function createDefaultContentStore(): ContentStoreData {
  const now = nowIso();
  return {
    schemaVersion: 1,
    projects: [
      {
        id: 'cproj-default',
        name: 'General Content',
        description: 'Articles, briefs, product copy, and SEO audits stored locally.',
        language: 'pt-PT',
        createdAt: now,
        updatedAt: now,
      },
    ],
    assets: [],
    templates: createDefaultContentTemplates(),
    audits: [],
    updatedAt: now,
  };
}

function isValidContentData(raw: unknown): raw is ContentStoreData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Partial<ContentStoreData>;
  return Array.isArray(obj.projects) && Array.isArray(obj.assets) && Array.isArray(obj.templates) && Array.isArray(obj.audits);
}

export class ContentStore {
  private readonly filePath: string;
  private data: ContentStoreData;
  private degradedReadOnly = false;
  private recoveryWarning: string | null = null;
  private quarantinedFile?: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'content-seo.json');
    const loaded = this.load();
    this.data = loaded.data;
    this.degradedReadOnly = loaded.degradedReadOnly;
    this.quarantinedFile = loaded.quarantinedFile;
    this.recoveryWarning = loaded.error ?? null;
  }

  private migrate(raw: unknown): ContentStoreData {
    const base = createDefaultContentStore();
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<ContentStoreData>;
    return {
      schemaVersion: 1,
      projects: Array.isArray(obj.projects) && obj.projects.length > 0 ? obj.projects : base.projects,
      assets: Array.isArray(obj.assets) ? obj.assets : [],
      templates: Array.isArray(obj.templates) && obj.templates.length > 0 ? obj.templates : base.templates,
      audits: Array.isArray(obj.audits) ? obj.audits : [],
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : nowIso(),
    };
  }

  private load() {
    return loadJsonSafe<ContentStoreData>(this.filePath, {
      createDefault: createDefaultContentStore,
      validate: isValidContentData,
      migrate: (raw) => this.migrate(raw),
      label: 'content-seo.json',
    });
  }

  private save(next: ContentStoreData = this.data): void {
    next.updatedAt = nowIso();
    writeJsonAtomic(this.filePath, next, {
      isValidBackup: isValidContentData,
      degradedReadOnly: this.degradedReadOnly,
      label: 'content-seo.json',
    });
    this.data = next;
  }

  public getRecoveryStatus(): { degradedReadOnly: boolean; warning: string | null; quarantinedFile?: string } {
    return {
      degradedReadOnly: this.degradedReadOnly,
      warning: this.recoveryWarning,
      quarantinedFile: this.quarantinedFile,
    };
  }

  public getSnapshot(): ContentStoreData {
    return JSON.parse(JSON.stringify(this.data)) as ContentStoreData;
  }

  public createProject(input: { name: string; client?: string; description?: string; language?: 'pt-PT' | 'en' }): ContentProject {
    const now = nowIso();
    const project: ContentProject = {
      id: makeId('cproj'),
      name: String(input.name || 'Content Project').trim().slice(0, 120),
      client: input.client?.trim().slice(0, 120),
      description: input.description?.trim().slice(0, 400),
      language: input.language === 'en' ? 'en' : 'pt-PT',
      createdAt: now,
      updatedAt: now,
    };
    this.data.projects.push(project);
    this.save();
    return project;
  }

  public createAsset(input: {
    projectId?: string;
    type?: ContentAssetType;
    language?: 'pt-PT' | 'en';
    title: string;
    metaDescription?: string;
    keywords?: string[];
    outline?: string[];
    body?: string;
    sources?: ContentAsset['sources'];
  }): ContentAsset {
    const now = nowIso();
    const projectId =
      input.projectId && this.data.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : this.data.projects[0]?.id || 'cproj-default';
    const asset: ContentAsset = {
      id: makeId('asset'),
      projectId,
      type: input.type || 'article',
      language: input.language === 'en' ? 'en' : 'pt-PT',
      title: String(input.title || 'Untitled Content').trim().slice(0, 200),
      metaDescription: String(input.metaDescription || '').trim().slice(0, 320),
      keywords: Array.isArray(input.keywords)
        ? [...new Set(input.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean))].slice(0, 30)
        : [],
      outline: Array.isArray(input.outline) ? input.outline.map((o) => String(o).trim()).filter(Boolean).slice(0, 20) : [],
      body: String(input.body || ''),
      status: 'draft',
      sources: Array.isArray(input.sources) ? input.sources.slice(0, 25) : [],
      versions: [],
      linkedDocumentId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.data.assets.unshift(asset);
    this.save();
    return asset;
  }

  public updateAsset(
    id: string,
    patch: Partial<{
      title: string;
      metaDescription: string;
      keywords: string[];
      outline: string[];
      body: string;
      status: ContentPublishStatus;
      linkedDocumentId: string | null;
      sources: ContentAsset['sources'];
    }>
  ): ContentAsset | null {
    const asset = this.data.assets.find((a) => a.id === id);
    if (!asset) return null;
    if (
      (patch.body !== undefined && patch.body !== asset.body) ||
      (patch.title !== undefined && patch.title !== asset.title)
    ) {
      asset.versions = [
        {
          id: makeId('cver'),
          savedAt: asset.updatedAt,
          title: asset.title,
          body: asset.body,
          metaDescription: asset.metaDescription,
        },
        ...asset.versions,
      ].slice(0, 30);
    }
    if (patch.title !== undefined) asset.title = String(patch.title).trim().slice(0, 200) || asset.title;
    if (patch.metaDescription !== undefined) asset.metaDescription = String(patch.metaDescription).trim().slice(0, 320);
    if (Array.isArray(patch.keywords)) asset.keywords = patch.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, 30);
    if (Array.isArray(patch.outline)) asset.outline = patch.outline.map((o) => String(o).trim()).filter(Boolean).slice(0, 20);
    if (patch.body !== undefined) asset.body = String(patch.body);
    if (patch.status) asset.status = patch.status;
    if (patch.linkedDocumentId !== undefined) asset.linkedDocumentId = patch.linkedDocumentId;
    if (Array.isArray(patch.sources)) asset.sources = patch.sources.slice(0, 25);
    asset.updatedAt = nowIso();
    this.save();
    return asset;
  }

  public deleteAsset(id: string): boolean {
    const idx = this.data.assets.findIndex((a) => a.id === id);
    if (idx === -1) return false;
    this.data.assets.splice(idx, 1);
    this.save();
    return true;
  }

  public recordAudit(report: SeoAuditReport): SeoAuditReport {
    this.data.audits = [report, ...this.data.audits].slice(0, 50);
    this.save();
    return report;
  }

  public exportAsset(id: string, format: 'markdown' | 'html'): { ok: true; filename: string; content: string; mimeType: string } | { ok: false; error: string } {
    const asset = this.data.assets.find((a) => a.id === id);
    if (!asset) return { ok: false, error: 'Content asset not found.' };
    const slug = asset.title.toLowerCase().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'content';
    if (format === 'html') {
      return {
        ok: true,
        filename: `${slug}.html`,
        mimeType: 'text/html; charset=utf-8',
        content: renderMarkdownToSafeHtml(asset.body, asset.title),
      };
    }
    const md = [
      '---',
      `title: "${asset.title.replace(/"/g, '\\"')}"`,
      `description: "${asset.metaDescription.replace(/"/g, '\\"')}"`,
      `keywords: [${asset.keywords.map((k) => `"${k}"`).join(', ')}]`,
      `status: ${asset.status}`,
      `language: ${asset.language}`,
      '---',
      '',
      `# ${asset.title}`,
      '',
      asset.body,
    ].join('\n');
    return {
      ok: true,
      filename: `${slug}.md`,
      mimeType: 'text/markdown; charset=utf-8',
      content: md,
    };
  }
}
