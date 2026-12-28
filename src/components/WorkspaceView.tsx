import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  Download,
  FilePlus2,
  Folder,
  History,
  Search,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  WorkspaceDocument,
  WorkspaceFolder,
  WorkspaceSpace,
} from '../shared/productivityTypes';
import { apiFetch } from '../utils/apiClient';
import { SafeRichText } from './SafeRichText';

export function WorkspaceView() {
  const [spaces, setSpaces] = useState<WorkspaceSpace[]>([]);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('all');
  const [filterMode, setFilterMode] = useState<'active' | 'favorites' | 'archived'>('active');
  const [search, setSearch] = useState('');
  const [previewMode, setPreviewMode] = useState<'edit' | 'preview'>('edit');
  const [showRevisions, setShowRevisions] = useState(false);

  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const latestEditRef = useRef<{
    docId: string;
    title: string;
    content: string;
    tags: string;
    dirty: boolean;
  } | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiFetch('/api/productivity/snapshot');
      if (!resp.ok) throw new Error('Failed to load workspace.');
      const data = await resp.json();
      setSpaces(Array.isArray(data.spaces) ? data.spaces : []);
      setFolders(Array.isArray(data.folders) ? data.folders : []);
      const docs = Array.isArray(data.documents) ? data.documents : [];
      setDocuments(docs);
      setSelectedDocId((prev) => prev || docs[0]?.id || null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const selectedDoc = documents.find((d) => d.id === selectedDocId) || null;

  useEffect(() => {
    if (!selectedDoc) {
      setDraftTitle('');
      setDraftContent('');
      setDraftTags('');
      return;
    }
    setDraftTitle(selectedDoc.title);
    setDraftContent(selectedDoc.content);
    setDraftTags(selectedDoc.tags.join(', '));
    setSaveState('idle');
  }, [selectedDoc?.id]);

  const saveDocument = useCallback(
    async (recordRevision = false, override?: { docId: string; title: string; content: string; tags: string }) => {
      const targetId = override?.docId ?? selectedDoc?.id;
      if (!targetId) return;
      const titleVal = (override?.title ?? draftTitle).trim() || 'Untitled Document';
      const contentVal = override?.content ?? draftContent;
      const tagsVal = (override?.tags ?? draftTags)
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      setSaveState('saving');
      setErrorMsg(null);
      try {
        const resp = await apiFetch(`/api/productivity/documents/${targetId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: titleVal,
            content: contentVal,
            tags: tagsVal,
            recordRevision,
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.document) throw new Error(data.error || 'Save failed.');
        setDocuments((prev) => prev.map((d) => (d.id === data.document.id ? data.document : d)));
        if (latestEditRef.current?.docId === targetId) {
          latestEditRef.current.dirty = false;
        }
        setSaveState('saved');
        if (recordRevision) {
          setNoticeMsg('Revision snapshot saved.');
        }
      } catch (err) {
        setSaveState('idle');
        setErrorMsg(err instanceof Error ? err.message : 'Autosave failed.');
      }
    },
    [selectedDoc, draftTitle, draftContent, draftTags]
  );

  // Track dirty state for safe flush on switch or unmount
  useEffect(() => {
    if (!selectedDoc) {
      latestEditRef.current = null;
      return;
    }
    const dirty =
      draftTitle !== selectedDoc.title ||
      draftContent !== selectedDoc.content ||
      draftTags !== selectedDoc.tags.join(', ');
    latestEditRef.current = {
      docId: selectedDoc.id,
      title: draftTitle,
      content: draftContent,
      tags: draftTags,
      dirty,
    };
  }, [selectedDoc, draftTitle, draftContent, draftTags]);

  // Flush pending edits on unmount (best-effort)
  useEffect(() => {
    return () => {
      const pending = latestEditRef.current;
      if (pending?.dirty) {
        void apiFetch(`/api/productivity/documents/${pending.docId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: pending.title.trim() || 'Untitled Document',
            content: pending.content,
            tags: pending.tags.split(',').map((t) => t.trim()).filter(Boolean),
            recordRevision: false,
          }),
        }).catch(() => {});
      }
    };
  }, []);

  // Debounced autosave — does NOT pollute revision snapshots (recordRevision: false)
  useEffect(() => {
    if (!selectedDoc) return;
    if (
      draftTitle === selectedDoc.title &&
      draftContent === selectedDoc.content &&
      draftTags === selectedDoc.tags.join(', ')
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void saveDocument(false);
    }, 1200);
    return () => clearTimeout(timer);
  }, [draftTitle, draftContent, draftTags, selectedDoc, saveDocument]);

  const handleSelectDocument = async (nextId: string) => {
    if (nextId === selectedDocId) return;
    const pending = latestEditRef.current;
    if (pending?.dirty) {
      await saveDocument(false, {
        docId: pending.docId,
        title: pending.title,
        content: pending.content,
        tags: pending.tags,
      });
    }
    setConfirmDeleteDocId(null);
    setSelectedDocId(nextId);
  };

  const handleCreateSpace = async () => {
    if (!newSpaceName.trim()) return;
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/productivity/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newSpaceName.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.space) throw new Error(data.error || 'Failed to create space.');
      setSpaces((prev) => [...prev, data.space]);
      setSelectedSpaceId(data.space.id);
      setNewSpaceName('');
      setNoticeMsg(`Space "${data.space.name}" created.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Space creation failed.');
    }
  };

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/productivity/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newFolderName.trim(),
          spaceId: selectedSpaceId !== 'all' ? selectedSpaceId : spaces[0]?.id,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.folder) throw new Error(data.error || 'Failed to create folder.');
      setFolders((prev) => [...prev, data.folder]);
      setNewFolderName('');
      setNoticeMsg(`Folder "${data.folder.name}" created.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Folder creation failed.');
    }
  };

  const handleCreateDocument = async () => {
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/productivity/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spaceId: selectedSpaceId !== 'all' ? selectedSpaceId : spaces[0]?.id,
          title: 'New Document',
          content: '## Overview\n\nStart writing here...',
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.document) throw new Error(data.error || 'Failed to create document.');
      setDocuments((prev) => [data.document, ...prev]);
      setSelectedDocId(data.document.id);
      setPreviewMode('edit');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Create failed.');
    }
  };

  const handleToggleFlag = async (field: 'favorite' | 'archived') => {
    if (!selectedDoc) return;
    try {
      const resp = await apiFetch(`/api/productivity/documents/${selectedDoc.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: !selectedDoc[field], recordRevision: false }),
      });
      const data = await resp.json();
      if (resp.ok && data.document) {
        setDocuments((prev) => prev.map((d) => (d.id === data.document.id ? data.document : d)));
      }
    } catch {
      setErrorMsg(`Failed to update ${field}.`);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    try {
      const resp = await apiFetch(`/api/productivity/documents/${docId}?confirmed=true`, {
        method: 'DELETE',
      });
      if (!resp.ok) throw new Error('Delete failed.');
      const next = documents.filter((d) => d.id !== docId);
      setDocuments(next);
      setConfirmDeleteDocId(null);
      setSelectedDocId(next[0]?.id || null);
      setNoticeMsg('Document deleted.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleRestoreRevision = async (revId: string) => {
    if (!selectedDoc) return;
    try {
      const resp = await apiFetch(`/api/productivity/documents/${selectedDoc.id}/restore/${revId}`, {
        method: 'POST',
      });
      const data = await resp.json();
      if (!resp.ok || !data.document) throw new Error(data.error || 'Restore failed.');
      setDocuments((prev) => prev.map((d) => (d.id === data.document.id ? data.document : d)));
      setDraftTitle(data.document.title);
      setDraftContent(data.document.content);
      setNoticeMsg('Revision restored.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Restore failed.');
    }
  };

  const handleAiAssist = async (mode: 'create_doc' | 'summarize_doc') => {
    setAiBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const resp = await apiFetch('/api/productivity/ai/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          prompt: aiPrompt.trim() || (mode === 'summarize_doc' ? 'Summarize this document concisely.' : 'Create a structured document draft.'),
          contextText: mode === 'summarize_doc' ? draftContent : undefined,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'AI helper unavailable (configure local Ollama model or enable cloud).');
        return;
      }
      if (mode === 'create_doc') {
        const createResp = await apiFetch('/api/productivity/documents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: aiPrompt.trim().slice(0, 80) || 'AI Draft',
            content: data.text,
            source: 'ai_draft',
            tags: ['ai-draft'],
          }),
        });
        const created = await createResp.json();
        if (createResp.ok && created.document) {
          setDocuments((prev) => [created.document, ...prev]);
          setSelectedDocId(created.document.id);
          setAiPrompt('');
          setNoticeMsg('AI draft created in Workspace (editable).');
        }
      } else {
        setNoticeMsg(data.text.slice(0, 600));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI assist failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const handleExportMarkdown = () => {
    if (!selectedDoc) return;
    const blob = new Blob([`# ${draftTitle}\n\n${draftContent}`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draftTitle.toLowerCase().replace(/[^a-z0-9]+/gi, '-') || 'document'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const insertSnippet = (snippet: string) => {
    setDraftContent((prev) => `${prev}${prev.endsWith('\n') || !prev ? '' : '\n'}${snippet}`);
  };

  const filteredDocs = documents.filter((d) => {
    if (filterMode === 'archived' && !d.archived) return false;
    if (filterMode === 'active' && d.archived) return false;
    if (filterMode === 'favorites' && (!d.favorite || d.archived)) return false;
    if (selectedSpaceId !== 'all' && d.spaceId !== selectedSpaceId) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        d.title.toLowerCase().includes(q) ||
        d.content.toLowerCase().includes(q) ||
        d.tags.some((t) => t.includes(q))
      );
    }
    return true;
  });

  return (
    <div className="flex h-full flex-col gap-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Workspace & Documents</h2>
          <p className="text-xs text-slate-400">
            Local-first Markdown & rich documents with folders, tags, autosave, and version history.
          </p>
        </div>
        <button
          onClick={handleCreateDocument}
          className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-cyan-500"
        >
          <FilePlus2 className="h-4 w-4" />
          New Document
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{errorMsg}</div>
      )}
      {noticeMsg && (
        <div className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs whitespace-pre-wrap text-cyan-100">{noticeMsg}</div>
      )}

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-12">
        {/* Sidebar list */}
        <div className="flex flex-col gap-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-3 lg:col-span-4 xl:col-span-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search docs or tags..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-8 pr-2.5 text-xs text-slate-100 placeholder-slate-500"
            />
          </div>

          <div className="flex gap-1 text-[11px]">
            {(['active', 'favorites', 'archived'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setFilterMode(m)}
                className={`flex-1 rounded-md px-2 py-1 capitalize ${
                  filterMode === m ? 'bg-cyan-600/30 text-cyan-200' : 'bg-slate-800/70 text-slate-400 hover:text-slate-200'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <select
            value={selectedSpaceId}
            onChange={(e) => setSelectedSpaceId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300"
          >
            <option value="all">All Spaces ({spaces.length})</option>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <div className="grid grid-cols-1 gap-1.5">
            <div className="flex gap-1">
              <input
                value={newSpaceName}
                onChange={(e) => setNewSpaceName(e.target.value)}
                placeholder="New space..."
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
              />
              <button
                type="button"
                onClick={() => void handleCreateSpace()}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                + Space
              </button>
            </div>
            <div className="flex gap-1">
              <input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="New folder..."
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
              />
              <button
                type="button"
                onClick={() => void handleCreateFolder()}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                + Folder
              </button>
            </div>
          </div>

          {folders.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-400">
              {folders.map((f) => (
                <span key={f.id} className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-950/60 px-2 py-0.5">
                  <Folder className="h-3 w-3 text-cyan-400" />
                  {f.name}
                </span>
              ))}
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
            {loading ? (
              <p className="p-2 text-xs text-slate-500">Loading documents...</p>
            ) : filteredDocs.length === 0 ? (
              <p className="p-2 text-xs text-slate-500">No documents match this view.</p>
            ) : (
              filteredDocs.map((doc) => (
                <button
                  key={doc.id}
                  onClick={() => void handleSelectDocument(doc.id)}
                  className={`w-full rounded-lg border p-2.5 text-left transition ${
                    doc.id === selectedDocId
                      ? 'border-cyan-500/50 bg-cyan-500/10 text-slate-100'
                      : 'border-slate-800 bg-slate-950/40 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium">{doc.title}</span>
                    {doc.favorite && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-slate-500">
                    {doc.tags.length > 0 ? doc.tags.map((t) => `#${t}`).join(' ') : doc.source || 'manual'}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Editor */}
        <div className="flex min-h-0 flex-col gap-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-4 lg:col-span-8 xl:col-span-9">
          {selectedDoc ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-1 text-lg font-semibold text-slate-100 focus:border-slate-700 focus:bg-slate-950 focus:outline-none"
                />
                <span className="text-[11px] text-slate-400">
                  {saveState === 'saving' ? 'Saving...' : saveState === 'saved' ? 'Autosaved' : `${selectedDoc.revisions.length} revs`}
                </span>
                <button
                  onClick={() => void saveDocument(true)}
                  title="Save Revision Snapshot"
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                >
                  Save Revision
                </button>
                <button
                  onClick={() => handleToggleFlag('favorite')}
                  title="Favorite"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <Star className={`h-4 w-4 ${selectedDoc.favorite ? 'fill-amber-400 text-amber-400' : ''}`} />
                </button>
                <button
                  onClick={() => handleToggleFlag('archived')}
                  title="Archive"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <Archive className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setShowRevisions((v) => !v)}
                  title="Revision history"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <History className="h-4 w-4" />
                </button>
                <button
                  onClick={handleExportMarkdown}
                  title="Export Markdown"
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                </button>
                <button
                  onClick={() => setConfirmDeleteDocId(selectedDoc.id)}
                  title="Delete document"
                  className="rounded-lg border border-rose-500/40 p-1.5 text-rose-300 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {confirmDeleteDocId === selectedDoc.id && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/50 bg-rose-950/30 px-3 py-2 text-xs text-rose-100">
                  <span>Permanently delete &ldquo;{selectedDoc.title}&rdquo;?</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleDeleteDocument(selectedDoc.id)}
                      className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                    >
                      Confirm Delete
                    </button>
                    <button
                      onClick={() => setConfirmDeleteDocId(null)}
                      className="rounded border border-slate-600 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-y border-slate-800 py-2">
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ['H2', '## Section Heading\n'],
                    ['List', '- Item\n'],
                    ['Todo', '- [ ] Task\n'],
                    ['Code', '```\ncode\n```\n'],
                    ['Quote', '> Key insight\n'],
                  ].map(([label, snippet]) => (
                    <button
                      key={label}
                      onClick={() => insertSnippet(snippet)}
                      className="rounded border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1 text-xs">
                  <button
                    onClick={() => setPreviewMode('edit')}
                    className={`rounded px-2.5 py-1 ${previewMode === 'edit' ? 'bg-cyan-600/30 text-cyan-200' : 'text-slate-400'}`}
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => setPreviewMode('preview')}
                    className={`rounded px-2.5 py-1 ${previewMode === 'preview' ? 'bg-cyan-600/30 text-cyan-200' : 'text-slate-400'}`}
                  >
                    Preview
                  </button>
                </div>
              </div>

              <input
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="Tags (comma-separated, e.g. project, research, notes)"
                className="rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-300 placeholder-slate-500"
              />

              {previewMode === 'edit' ? (
                <textarea
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  className="min-h-[260px] flex-1 resize-none rounded-lg border border-slate-800 bg-slate-950/70 p-3 font-mono text-sm leading-relaxed text-slate-100 focus:border-cyan-500/60 focus:outline-none"
                />
              ) : (
                <div className="min-h-[260px] flex-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/50 p-4 text-sm text-slate-200">
                  <SafeRichText text={draftContent} />
                </div>
              )}

              {showRevisions && selectedDoc.revisions.length > 0 && (
                <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-slate-700/70 bg-slate-950/70 p-2.5 text-xs">
                  {selectedDoc.revisions.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">
                        {new Date(r.savedAt).toLocaleString()} · {r.title}
                      </span>
                      <button
                        onClick={() => handleRestoreRevision(r.id)}
                        className="rounded border border-cyan-500/40 px-2 py-0.5 text-[11px] text-cyan-300 hover:bg-cyan-500/10"
                      >
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Local AI bar */}
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2">
                <Sparkles className="h-4 w-4 text-cyan-400" />
                <input
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Ask local AI to draft a new document or summarize..."
                  className="min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
                />
                <button
                  onClick={() => handleAiAssist('create_doc')}
                  disabled={aiBusy}
                  className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                >
                  Draft New Doc
                </button>
                <button
                  onClick={() => handleAiAssist('summarize_doc')}
                  disabled={aiBusy || !draftContent.trim()}
                  className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  Summarize
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center text-xs text-slate-500">
              Select a document or create a new one.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
