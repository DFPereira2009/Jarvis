<div align="center">

<img src="./public/icon.svg" alt="Logótipo do Jarvis" width="84" height="84" />

# Jarvis

**Assistente de IA Pessoal Local-First para Windows**

Instale e utilize o Jarvis como qualquer aplicação Windows — **sem exigir Node.js, Git, Python, terminal ou base de dados externa aos utilizadores finais**.

[![Descarregar Instalador NSIS](https://img.shields.io/badge/Instalador-Jarvis--Setup--1.4.0--x64.exe-0ea5e9?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-1.4.0-x64.exe)
[![Descarregar Portable](https://img.shields.io/badge/Portable-Jarvis--Portable--1.4.0--x64.exe-10b981?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-1.4.0-x64.exe)
[![Todas as Releases](https://img.shields.io/badge/GitHub-Releases-1e293b?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases)

[![Licença: MIT](https://img.shields.io/badge/Licen%C3%A7a-MIT-38bdf8.svg)](./LICENSE)
[![Plataforma: Windows 10/11 x64](https://img.shields.io/badge/Plataforma-Windows%2010%2F11%20x64-0ea5e9.svg)](./WINDOWS_EXE_GUIDE.md)
[![Versão](https://img.shields.io/badge/Vers%C3%A3o-1.4.0-0284c7.svg)](./CHANGELOG.md)
[![CI](https://img.shields.io/badge/CI-Lint%20%2B%20Build%20%2B%20Tests-10b981.svg)](./.github/workflows/ci.yml)

</div>

---

## O que é o Jarvis

O **Jarvis** é uma aplicação desktop **local-first e híbrida** de inteligência artificial pessoal para **Windows 10/11 (x64)**. Reúne conversa com modelos de IA locais ou cloud, **memória persistente em grafo de conhecimento (SQLite + FTS5)**, pesquisa web verificada, navegador integrado com contexto explícito para IA e integração opcional com impressoras 3D na rede local (LAN).

Os seus dados, configurações e memória ficam armazenados localmente no seu computador. O uso de fornecedores cloud ou do **Ollama** (modelos locais) é opcional e depende sempre da sua escolha.

> [!NOTE]
> **Estado atual e versão:** `1.4.0` (Windows desktop x64 — em validação antes da release final). A publicação oficial no GitHub Releases é acionada pelo maintainer através de uma tag Git `v*` — consulte a [página de Releases](https://github.com/DFPereira2009/Jarvis/releases). Atualmente não existem capturas de ecrã estáticas incluídas neste repositório.

---

## Escolha o Seu Modo de Utilização

| Modo | Ficheiro / Comando | Indicado Para | Localização dos Dados | Guia Completo |
| --- | --- | --- | --- | --- |
| **A. Instalação Normal (NSIS)** *(Recomendado)* | `Jarvis-Setup-1.4.0-x64.exe` | Utilização diária no Windows 10 / 11 | `%APPDATA%\Jarvis\data\` | [Guia de Instalação Windows](./WINDOWS_EXE_GUIDE.md#a-instalação-normal-nsis) |
| **B. Versão Portable** | `Jarvis-Portable-1.4.0-x64.exe` | Execução a partir de pasta ou pen USB sem instalação | `<PastaDoExecutável>\Jarvis-Data\` *(com fallback para `%APPDATA%\Jarvis\data\` se só-leitura)* | [Guia Portable](./WINDOWS_EXE_GUIDE.md#b-versão-portable) |
| **C. Desenvolvimento** | `npm run dev:desktop` | Contribuidores e compilação a partir do código-fonte | `./data` no workspace (ou AppData em preview de produção) | [Guia de Desenvolvimento e Releases](./docs/windows-desktop.md#desenvolvimento-a-partir-do-código-fonte) |

---

## Principais Funcionalidades Implementadas

- **IA Local e Cloud (Híbrida):**
  - Integração opcional com **Ollama** local (deteção automática de estado, hardware e modelos instalados, sem descarregar modelos automaticamente).
  - Adaptadores opcionais para **OpenRouter**, **NVIDIA NIM** e **Google Gemini**, utilizando apenas as chaves API que configurar em **Settings → API Keys & Secrets**.
  - Seletor rápido de modelo no HUD e proteção de consentimento explícito antes de enviar conteúdo sensível para fornecedores cloud.
- **Memória Persistente Local (`SQLite + FTS5`):**
  - Grafo de conhecimento local com entidades, relações temporais, pesquisa BM25 + semântica, deteção de contradições e backups locais.
- **Navegador Integrado e Contexto de Página para IA (introduzido na v1.3.0):**
  - Navegador `WebContentsView` embutido no Electron com controlo explícito de partilha de página (**`page`**, **`selection`** ou **`metadata`**) e modos **`one_shot`** ou **`linked`**.
  - Isolamento contra injeção de prompts, redação automática de segredos e aviso antes de enviar contexto para fornecedores cloud.
- **Pesquisa Web Verificada:**
  - Suporte a **SearXNG**, **Wikipedia**, **Brave Search**, **Tavily** e **LangSearch** (REST API e MCP Streamable HTTP), com proteção contra SSRF e comunicação clara de erros/fallback.
- **Central de Integrações e MCP:**
  - Catálogo unificado com estado real dos fornecedores de IA, pesquisa web e servidores MCP. *(Integrações de terceiros listadas na UI como **Planned** ainda **não** estão implementadas.)*
- **3D Print Studio e Controlo de Impressoras 3D (LAN):**
  - Editor de mesa de impressão, descoberta de modelos, integração com slicers externos e adaptadores LAN com confirmação explícita para **Klipper / Moonraker**, **OctoPrint** e **Creality Stock LAN**.
- **Integração Nativa Windows:**
  - Janela persistente multi-monitor, ícone no tabuleiro do sistema (*system tray*), notificações toast nativas, mixer de áudio Windows Core Audio, bloqueio de instância única e sistema de atualizações via GitHub Releases (instalação NSIS).

---

## Arquitetura Geral (Local-First / Híbrida)

- **Shell Desktop (`electron/`):** Electron 35 com `contextBridge` endurecido, sandbox no preload, navegador `WebContentsView` isolado, gestão segura de processos filhos e atualizador nativo (`electron-updater` / GitHub Releases).
- **Frontend (`src/`):** React 19 + TypeScript + Tailwind CSS compilados com Vite (`dist/`).
- **Backend Local (`server.ts` e `server/`):** Express + `node:sqlite` (FTS5) empacotado com esbuild (`dist-server/server.mjs`), escutando localmente em `127.0.0.1` por omissão.
- **Configuração em Camadas:** `appDefaults → osDefaults → installDefaults → jarvis.config.json → env → runtime`, com migrações de esquema e cofre de segredos encriptado (`secrets.vault.json`, AES-256-GCM).

> Para detalhes técnicos aprofundados, consulte [Arquitetura do Sistema](./docs/architecture.md).

---

## Plataformas Suportadas

- **Windows 10 / 11 (64-bit x64):** Plataforma desktop principal distribuída via instalador NSIS (`Jarvis-Setup-1.4.0-x64.exe`) e executável Portable (`Jarvis-Portable-1.4.0-x64.exe`).
- **Desenvolvimento multiplataforma:** Compilação do frontend/servidor e validação de staging (`npm run build:electron:prepare`) podem ser executadas em Windows, Linux ou macOS com Node.js 22 LTS+.

*(Consulte a matriz completa de compatibilidade e requisitos em [`docs/compatibility.md`](./docs/compatibility.md).)*

---

## Início Rápido

1. **Utilizador final (Windows):** Siga o [Guia de Instalação Windows (`WINDOWS_EXE_GUIDE.md`)](./WINDOWS_EXE_GUIDE.md) para descarregar, verificar o `SHA256SUMS.txt`, instalar (NSIS) ou executar (Portable), concluir o assistente inicial e configurar IA local (Ollama) ou cloud.
2. **Programador:** Siga o [Guia de Desenvolvimento, Empacotamento e Releases (`docs/windows-desktop.md`)](./docs/windows-desktop.md) para clonar, instalar dependências, correr `npm run dev:desktop`, compilar binários Windows ou executar as 18 suites de testes automatizados (`npm run verify`).

---

## Documentação Organizada

Cada documento tem uma responsabilidade clara para evitar duplicação:

| Documento | Público-Alvo | Conteúdo Principal |
| --- | --- | --- |
| **`README.md`** *(este ficheiro)* | Todos | Apresentação, resumo de funcionalidades, modos de utilização e índice. |
| [`WINDOWS_EXE_GUIDE.md`](./WINDOWS_EXE_GUIDE.md) | Utilizadores finais | Instalação NSIS, modo Portable, primeiro arranque, atualizações, dados/privacidade e resolução de problemas. |
| [`docs/windows-desktop.md`](./docs/windows-desktop.md) | Programadores / Maintainers | Setup de desenvolvimento, scripts, compilação `.exe`, smoke tests Windows, mixer de áudio e GitHub Releases (canais Alpha/Beta/RC/Stable). |
| [`docs/compatibility.md`](./docs/compatibility.md) | Todos | Matriz de compatibilidade Windows, requisitos reais, auditoria de dependências e diferenças NSIS vs. Portable. |
| [`docs/architecture.md`](./docs/architecture.md) | Programadores | Arquitetura interna Electron, backend, segurança e fluxos de dados. |
| [`docs/memory-and-research.md`](./docs/memory-and-research.md) | Programadores | Grafo de conhecimento SQLite + FTS5 e pipeline de pesquisa web. |
| [`docs/printer-integration.md`](./docs/printer-integration.md) | Programadores / Makers | Adaptadores universais para impressoras 3D na rede local. |
| [`docs/3d-print-studio.md`](./docs/3d-print-studio.md) | Programadores / Makers | Arquitetura do 3D Print Studio e decisões de slicer (ADR). |
| [`docs/WINDOWS_VALIDATION_CHECKLIST.md`](./docs/WINDOWS_VALIDATION_CHECKLIST.md) | QA / Maintainers | Checklist final de validação manual no Windows (etapas A–E). |
| [`docs/FINAL_RELEASE_STATUS.md`](./docs/FINAL_RELEASE_STATUS.md) | Todos | Estado final dos entregáveis (Fases 1–10), limitações e requisitos de publicação. |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | Contribuidores | Regras de contribuição e pull requests. |
| [`SECURITY.md`](./SECURITY.md) | Todos | Política de segurança e reporte de vulnerabilidades. |
| [`CHANGELOG.md`](./CHANGELOG.md) | Todos | Histórico de versões e alterações. |

---

## Licença

Distribuído sob a licença **MIT**. Consulte o ficheiro [`LICENSE`](./LICENSE).
