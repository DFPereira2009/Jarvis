# Jarvis — Desenvolvimento, Empacotamento Windows e Releases

**Versão de referência:** `1.4.0`

Este documento destina-se a **programadores e maintainers** do Jarvis. Para instruções de instalação e utilização destinadas a utilizadores finais (NSIS, Portable, primeiro arranque, atualizações, dados e troubleshooting), consulte [`WINDOWS_EXE_GUIDE.md`](../WINDOWS_EXE_GUIDE.md).

O Jarvis utiliza **Electron 35 + `electron-builder`** (`scripts/build-electron.mjs`, `electron/electron-builder.yml`, `build-windows.bat` e `.github/workflows/build-windows.yml`) para empacotar o frontend React, o backend Express + `node:sqlite` (FTS5) e dependências mínimas de runtime em executáveis Windows `x64`.

---

## Desenvolvimento a partir do código-fonte

### Pré-requisitos (apenas para programadores)

- **Node.js 22 LTS** ou superior (necessário para o módulo nativo `node:sqlite`)
- **Git**
- **npm** (gestor único de pacotes; os `package-lock.json` estão incluídos, sem `--legacy-peer-deps`)
- Para gerar binários Windows `.exe` localmente: **Windows 10 / 11 (x64)**

> [!TIP]
> **PowerShell restrito no Windows:** se o PowerShell bloquear scripts `npm`, utilize `npm.cmd` (por exemplo `npm.cmd ci`, `npm.cmd run dev:desktop`) ou execute uma vez `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Instalação de dependências

```bash
git clone https://github.com/DFPereira2009/Jarvis.git
cd Jarvis
npm ci
npm --prefix electron ci
```

### Execução em desenvolvimento

| Comando | Descrição |
| --- | --- |
| `npm run dev:desktop` | Inicia backend + Vite, aguarda `/api/health` e abre a janela desktop nativa Electron. |
| `npm run build` | Gera `src/shared/build-info.generated.ts`, `electron/build-info.json`, compila frontend (`dist/`) e empacota o backend (`dist-server/server.mjs`). |
| `npm run start:desktop` | Abre o Electron diretamente sobre o bundle de produção compilado (sem Vite). |
| `npm run dev:browser` | Servidor de desenvolvimento opcional em modo browser para inspeção rápida de UI. |

### Estrutura principal do projeto

- `src/` — Frontend React 19 + TypeScript + Tailwind CSS (`components/`, `hooks/`, `shared/`, `utils/`).
- `server.ts` e `server/` — Backend Express local, configuração/segredos (`config/`), memória SQLite + FTS5 (`memory/`), pesquisa web (`research/`), fornecedores de IA (`ai-providers/`), orquestrador (`orchestrator/`), integrações/MCP (`integrations/`), segurança (`security/`), impressoras 3D (`printers/`) e 3D Print Studio (`print-studio/`).
- `electron/` — Processo principal Electron 35 (`main.cjs`, `preload.cjs`, `backend-manager.cjs`, `browser-manager.cjs`, `ipc-handlers.cjs`, `ollama-runtime.cjs`, `screen-recorder.cjs`, `audio-mixer.cjs`, `updater.cjs`, `security.cjs`, `window-state.cjs`, `electron-builder.yml` e testes).
- `scripts/` — Scripts de compilação, validação, versionamento e releases (`build-electron.mjs`, `bump-version.mjs`, `generate-build-info.mjs`, `prepare-release-notes.mjs`, `verify-native-deps.mjs`, `test-windows-release.ps1`).
- `.github/workflows/` — Pipelines de CI (`ci.yml`) e build/publicação Windows (`build-windows.yml`).
- `docs/` — Documentação técnica complementar.

---

## Compilação de executáveis Windows (`.exe`)

```bash
npm run build:win
```

Ou execute **`build-windows.bat`** no Explorador de Ficheiros do Windows.

Alvos individuais:

- `npm run build:win:nsis` → gera `electron/dist-installer/Jarvis-Setup-<versão>-x64.exe` + `SHA256SUMS.txt`
- `npm run build:win:portable` → gera `electron/dist-installer/Jarvis-Portable-<versão>-x64.exe` + `SHA256SUMS.txt`
- `npm run build:win:dir` → gera apenas a pasta descompactada `electron/dist-installer/win-unpacked/`
- `npm run build:electron:prepare` → valida bundles, dependências nativas e prepara `electron/server-runtime/` em qualquer SO (Windows/Linux/macOS) sem gerar `.exe`

*(Todos os scripts `dist:*` em `electron/package.json` incluem `--publish never` para impedir uploads acidentais fora do job de publicação.)*

### Verificações automáticas de pré-empacotamento (`scripts/build-electron.mjs`)

1. Exige **Node.js 22+**.
2. **Paridade de versão:** confirma `package.json == electron/package.json` (e a tag `v*` quando definida em `GITHUB_REF_NAME` ou `JARVIS_RELEASE_TAG`).
3. Compila `dist/index.html` (Vite) e `dist-server/server.mjs` (esbuild), salvo se `--skip-build` for passado.
4. Confirma ausência de imports estáticos de `vite` em produção e valida que todas as dependências externas do servidor estão em `RUNTIME_DEPENDENCY_NAMES` (`@google/genai`, `dotenv`, `express`, `qrcode`, `ws`).
5. Confirma paridade de `buildId` entre frontend, backend e `electron/build-info.json`.
6. Valida os ficheiros obrigatórios do Electron, ausência de `require` inseguro em `preload.cjs` e presença de `electron/assets/icon.ico`.
7. Prepara `electron/server-runtime/node_modules` em modo produção (`npm ci --omit=dev`).
8. Empacota com listas estritas em `electron/electron-builder.yml` (excluindo `data/`, `.env` e `config/` de desenvolvimento).
9. Verifica tamanho mínimo dos `.exe` gerados e escreve `electron/dist-installer/SHA256SUMS.txt`.

---

## Testes automatizados

| Comando | O que executa |
| --- | --- |
| `npm run lint` | Verificação TypeScript (`tsc --noEmit`). |
| `npm run test:all` | Executa as **18 suites** automatizadas: `test`, `test:workspace`, `test:ai`, `test:auth`, `test:config`, `test:memory`, `test:research`, `test:expansion`, `test:security`, `test:phase3`, `test:phase4`, `test:phase4_1`, `test:phase4_2`, `test:phase4_3`, `test:phase5`, `test:printer`, `test:print-studio` e `test:electron`. |
| `npm run test:electron` | Valida Electron, navegador integrado, contexto de página (Fase 5), runtime Ollama e automação de releases (Fase 6). |
| `npm run verify` | Executa `lint` + `build` + `test:all` + `build-electron.mjs --prepare-only`. |

### Smoke test Windows (`scripts/test-windows-release.ps1`)

Executado automaticamente no CI (`windows-latest`):

- Verifica `SHA256SUMS.txt`, `latest.yml` e `*.blockmap`.
- Testa instalação silenciosa NSIS (`/S /D=<dir>`).
- Arranca o backend empacotado e valida `GET /api/health` (`ok: true`, `status: 'ready'`, `memoryEngine: 'sqlite-fts5'`) sem Ollama.
- Simula upgrade sobre dados canário em `%APPDATA%\Jarvis\data` e confirma preservação.
- Testa desinstalação silenciosa (`/S`) confirmando remoção dos binários e preservação dos dados.
- Valida resolução de armazenamento Portable para `Jarvis-Data`.

---

## Mixer de áudio nativo do Windows

Na shell desktop Windows, `electron/audio-mixer.cjs` expõe telemetria e controlo real via `window.jarvisDesktop`:

- **Endpoints e volume/mute principal:** Windows Core Audio (`IMMDeviceEnumerator`, `IAudioEndpointVolume`, `IMMNotificationClient`).
- **Sessões por aplicação:** `IAudioSessionManager2` / `ISimpleAudioVolume`.
- **Troca de dispositivo predefinido:** `IPolicyConfig` quando exposto pelo Windows; reporta honestamente `false` quando indisponível.

---

## Gravação e captura de ecrã nativa (v1.4.0 Fase 2 / Fase 2.1)

Implementação **clean-room** compatível com licença **MIT** (`electron/screen-recorder.cjs`, `src/shared/screenRecorder.ts`, `src/components/ScreenRecorderView.tsx`), sem código, assets ou dependências do Cap (AGPL-3.0) e sem binários externos (FFmpeg, Python ou drivers adicionais):

- **APIs nativas:** Electron 35 `desktopCapturer`, `screen`, `dialog`, `shell` e `MediaRecorder` (`video/webm` VP9/VP8 + Opus; capturas estáticas em `.png`).
- **Armazenamento local confinado:** ficheiros guardados em `<dataDir>/recordings/` com índice atómico `recordings.json`, nomes sanitizados (incluindo nomes reservados Windows), validação de cabeçalhos mágicos em PNG/JPEG, validação estrita de `sourceId` (`screen:`/`window:` + cache de `desktopCapturer`), proteção contra *path traversal*/symlinks/junctions (incluindo `realpath` da diretoria `recordings/`), backup automático único (`recordings.json.corrupt.<timestamp>.bak`) em caso de índice corrompido, exportação assíncrona com validação de extensão compatível, rename/delete transacionais e eliminação apenas com confirmação explícita.
- **Recuperação e encerramento seguro (Fase 2.1):** deteção de ficheiros `.part` órfãos no arranque (nunca eliminados automaticamente) com ações explícitas **Recover / Finalize** (validação de cabeçalho EBML) e **Delete** confirmado; coordenação graciosa entre processo principal e renderer ao fechar a janela, escolher **Quit Jarvis** na Tray ou chamar `app.quit()` (aguarda paragem e *flush* do último chunk com timeout seguro e preservação parcial).
- **Privacidade:** zero captura silenciosa (miniaturas só carregam após clique explícito em *Load Sources*), zero uploads cloud, zero envio automático a modelos de IA e indicador ativo persistente na sidebar/Tray.
- **Limitações conhecidas no Windows 10/11 e WebM:** o áudio do sistema via loopback WASAPI do Chromium funciona principalmente em captura de ecrã completo (o isolamento de áudio por janela individual não é garantido); ficheiros WebM produzidos em streaming pelo `MediaRecorder` do Chromium podem omitir duração final e índices de *seek* (`EBML Cues`) em alguns leitores (sem adicionar FFmpeg/binários externos na `1.4.0`); `readRecordingChunk()` mantém API síncrona endurecida com `fstatSync(fd)` para preservar o contrato atual; janelas protegidas por DRM surgem a preto por restrição do SO.

---

## Publicação de Releases oficiais (Maintainers) {#publishing-an-official-release}

O workflow **`.github/workflows/build-windows.yml`** automatiza compilação, validação, checksums e publicação de releases ao receber uma tag Git `v*`:

1. Atualize a versão em `package.json`, `electron/package.json`, `electron/build-info.json` e `CHANGELOG.md` através de `node scripts/bump-version.mjs <patch|minor|major|X.Y.Z[-canal.N]>`.
2. Execute localmente a verificação e um dry-run das notas:
   ```bash
   npm run verify
   node scripts/prepare-release-notes.mjs --skip-artifacts --tag v1.4.0
   ```
3. Quando estiver pronto para publicar, crie e envie a tag correspondente:
   ```bash
   git tag v1.4.0
   git push origin main v1.4.0
   ```
4. O workflow executa:
   - **`concurrency`** (`cancel-in-progress: false`) para evitar execuções duplicadas para a mesma tag.
   - Validação de paridade entre tag, `package.json` e `electron/package.json`, ordenação monotónica SemVer (até 100 releases) e bloqueio de tags já publicadas.
   - `build-and-test` (`windows-latest`, `permissions: contents: read`): `npm ci --include=optional`, `verify-native-deps.mjs`, `lint`, `build`, `test:all`, empacotamento `--publish never`, auditoria Authenticode (`WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` opcionais), `test-windows-release.ps1`, verificação de artefactos não vazios e `prepare-release-notes.mjs --require-updater-metadata` (incluindo verificação anti-segredos/PII).
   - `publish-release` (`ubuntu-latest`, `permissions: contents: write`): re-verifica `sha256sum -c SHA256SUMS.txt`, valida metadados e canais, confirma que não existe release não-rascunho para a tag e publica via `softprops/action-gh-release` (`body_path: dist-release/release-notes.md`, `draft: false`, `fail_on_unmatched_files: true`).

### Canais de lançamento

| Canal | Exemplo de Tag | `prerelease` | `make_latest` |
| --- | --- | --- | --- |
| **Stable** | `v1.4.0` | `false` | `true` |
| **Alpha** | `v1.4.0-alpha.1` | `true` | `false` |
| **Beta** | `v1.4.0-beta.1` | `true` | `false` |
| **Release Candidate (RC)** | `v1.4.0-rc.1` | `true` | `false` |
| **Outros sufixos** | `v1.4.0-preview.1` | `true` | `false` |

Também é possível disparar builds de teste manuais (sem publicar release) em **GitHub → Actions → Build Jarvis Windows EXE → Run workflow**.
