# Jarvis — Requisitos, Compatibilidade e Fiabilidade de Instalação

**Versão de referência:** `1.3.0`

Este documento apresenta a matriz de compatibilidade, os requisitos reais verificados no código e nas dependências do projeto, e as diferenças técnicas entre os modos **NSIS** e **Portable**.

> Para instruções passo a passo de instalação e utilização, consulte [`WINDOWS_EXE_GUIDE.md`](../WINDOWS_EXE_GUIDE.md). Para desenvolvimento e empacotamento, consulte [`docs/windows-desktop.md`](./windows-desktop.md).

---

## 1. Matriz de Compatibilidade Windows

| Ambiente | Classificação | Evidência Técnica / Notas |
| --- | --- | --- |
| **Windows 10 x64** *(build 19041+)* | **Oficialmente suportado** | Alvo `nsis` + `portable` (`x64`) em `electron/electron-builder.yml`; Electron 35 + Node.js integrado. |
| **Windows 11 x64** | **Oficialmente suportado** | Alvo principal de empacotamento e runner CI (`windows-latest`). |
| **Windows sem privilégios de administrador** | **Oficialmente suportado** | Instalador NSIS usa `perMachine: false` e `requestedExecutionLevel: asInvoker`; Portable grava em `Jarvis-Data\` se a pasta permitir escrita (ou faz fallback para `%APPDATA%\Jarvis\data\`). |
| **Windows 11 ARM64 (emulação x64)** | **Pode funcionar, não validado** | Não existe build nativo `arm64` configurado em `electron/electron-builder.yml` nem nos scripts `dist:*` (`--x64`). |
| **Windows com políticas corporativas restritivas** *(AppLocker, SmartScreen bloqueado, proxy HTTPS, intervalos Hyper-V excluídos)* | **Pode funcionar, não validado** | O backend usa fallback limitado de porta até porta efémera `0` (`findFreePort()`), mas políticas de antivírus/AppLocker/proxy podem bloquear execução unsigned ou APIs externas. |
| **Windows ARM64 nativo** | **Não suportado** | Sem alvo de compilação `arm64` nem empacotamento configurado. |
| **Windows x86 (32-bit)** | **Não suportado** | Sem alvo `ia32`; Electron 35 e pacotes nativos do projeto são apenas 64-bit. |
| **Windows 7 / 8 / 8.1** | **Não suportado** | Fora do suporte do Electron 35 e do Node.js 22+. |
| **Linux / macOS (pacote desktop final)** | **Não suportado como release oficial** | Não existem alvos de empacotamento para Linux/macOS em `electron-builder.yml`; apenas desenvolvimento, testes e staging (`--prepare-only`) são suportados. |

---

## 2. Requisitos do Utilizador Final vs. Desenvolvimento

### Utilizador Final (NSIS ou Portable)

- **Ferramentas de desenvolvimento obrigatórias:** **Nenhuma.** Não é necessário instalar Node.js, npm, Git nem Python.
- **Runtime incluído:** Electron 35 (Chromium + Node.js integrado executado via `ELECTRON_RUN_AS_NODE=1` para o backend local em `127.0.0.1`).
- **Base de dados incluída:** `node:sqlite` (FTS5) nativo do Node.js integrado — sem servidor de base de dados externo.
- **Dependências externas opcionais:**
  - **Ollama** (apenas para modelos de IA locais; o Jarvis abre e funciona com fornecedores cloud sem Ollama).
  - **Chaves API cloud** (apenas se usar **OpenRouter**, **NVIDIA NIM** ou **Google Gemini**).
  - **Chaves de pesquisa web** (apenas se usar **LangSearch**, **Tavily** ou **Brave Search**; Wikipedia e instâncias SearXNG públicas/próprias não exigem chave).
  - **Rede local (LAN)** (apenas para impressoras 3D Klipper/Moonraker, OctoPrint ou Creality Stock LAN).

### Desenvolvimento e Compilação

- **Node.js `>= 22.0.0` (22 LTS recomendado)** — obrigatório por `package.json` (`engines.node`) e `node:sqlite`.
- **Git** — para clonar o repositório e gerir tags.
- **npm** — instalação reproduzível via `npm ci --include=optional` (raiz e `electron/`) e `npm ci --omit=dev` (`electron/server-runtime/`).
- **Windows 10/11 x64** — necessário para compilar localmente os executáveis `.exe` e executar `scripts/test-windows-release.ps1`.

---

## 3. Auditoria de Dependências e Runtime Empacotado

| Camada | Ficheiros | Estado |
| --- | --- | --- |
| **Raiz (build & frontend)** | `package.json`, `package-lock.json` | Versões alinhadas em `1.3.0`; **15 entradas nativas opcionais** (`win32:x64`, `win32:arm64`, `linux:x64`) verificadas com integridade `sha512-` por `scripts/verify-native-deps.mjs`. |
| **Electron (shell & builder)** | `electron/package.json`, `electron/package-lock.json` | Versões alinhadas em `1.3.0`; `electron-updater` em `dependencies`, `electron` e `electron-builder` em `devDependencies`. |
| **Runtime do servidor empacotado** | `electron/server-runtime/package.json`, `electron/server-runtime/package-lock.json` | Versões alinhadas em `1.3.0`; contém apenas **5 dependências de produção**: `@google/genai`, `dotenv`, `express`, `qrcode` e `ws`. |
| **Dependências de desenvolvimento excluídas** | `electron/electron-builder.yml` | Allowlists estritas em `files` e `extraResources`; `vite`, `tsx`, `typescript`, `esbuild`, `data/`, `.env` e `config/` não entram no pacote final. |

*(Nota: `dotenv` permanece em `RUNTIME_DEPENDENCY_NAMES` por compatibilidade e estabilidade, mesmo quando `esbuild` otimiza imports em `dist-server/server.mjs`.)*

---

## 4. Compatibilidade NSIS vs. Portable

| Aspeto | NSIS (`Jarvis-Setup-1.3.0-x64.exe`) | Portable (`Jarvis-Portable-1.3.0-x64.exe`) |
| --- | --- | --- |
| **Local de dados** | `%APPDATA%\Jarvis\data\` *(reutiliza `%APPDATA%\OpenJarvis\data\` se for uma instalação legada)* | `<PastaDoExecutável>\Jarvis-Data\` *(fallback automático para `%APPDATA%\Jarvis\data\` se a pasta for só-leitura)* |
| **Preservação em atualização** | Mantém `%APPDATA%\Jarvis\data\` intacto | Mantém `Jarvis-Data\` ao substituir manualmente o executável |
| **Preservação em desinstalação** | `deleteAppDataOnUninstall: false` (dados preservados) | Controlada pelo utilizador (apagar `.exe` não apaga `Jarvis-Data\`) |
| **Segredos (`secrets.vault.json`)** | Encriptação AES-256-GCM; chave protegida no Windows via **DPAPI (`dpapi-current-user`)** | Mesma proteção DPAPI: ao mudar para outro PC ou outra conta Windows, chaves API precisam de ser reintroduzidas |
| **Atualização automática** | In-place via `electron-updater` com confirmação explícita | Manual (abre página oficial de Releases no GitHub) |
| **Elevação de administrador** | Não exigida (`perMachine: false`, `asInvoker`) | Não exigida (desde que a pasta seja gravável) |

---

## 5. Fiabilidade do Backend e Independência de IA

- **Portas locais (`electron/backend-manager.cjs`):** Vinculado apenas a `127.0.0.1`. `findFreePort()` testa de forma iterativa e limitada (máx. 50 tentativas) a partir da porta preferida, ignora `EADDRINUSE`/`EACCES`, faz fallback para porta efémera `0` atribuída pelo SO e lança erro diagnóstico claro se o loopback estiver totalmente bloqueado.
- **Encerramento limpo (`electron/main.cjs`):** `before-quit` faz `dispose()` de atualizador, navegador, mixer de áudio e system tray, e encerra `ollamaRuntime` + `backendManager` com `Promise.allSettled` (fallback `taskkill /T /F` apenas para o PID gerido no Windows).
- **Independência de fornecedores cloud:** OpenRouter, NVIDIA NIM e Google Gemini não dependem de `ollama-runtime.cjs` nem de Ollama instalado.
- **Recuperação de Ollama:** `ollama-runtime.cjs` verifica novamente o endpoint (`probeImpl`) em cada `ensureRunning()`, adotando automaticamente uma instância externa se for iniciada mais tarde (`status = 'ready'`, `ownership = 'external'`). Nunca descarrega modelos automaticamente.
