# Jarvis v1.3.0 — Relatório de Estado Final dos Entregáveis

**Versão:** `1.3.0`  
**Plataforma principal:** Windows 10 / 11 (x64)  
**Data de preparação:** `2026-12-26`  
**Estado de validação Windows:** **Pendente de validação manual num computador Windows 10/11 x64**

> Este documento resume o estado técnico e documental do Jarvis após a conclusão das **Fases 1 a 10**. **Não** declara que o Jarvis foi totalmente validado em Windows: todas as verificações automatizadas foram executadas em ambiente Linux x64 e os testes manuais em Windows estão consolidados em [`docs/WINDOWS_VALIDATION_CHECKLIST.md`](./WINDOWS_VALIDATION_CHECKLIST.md).

---

## 1. Estado das Fases 1 a 10

| Fase | Descrição | Estado |
| --- | --- | --- |
| **Fases 1–4** | Base desktop Windows, memória SQLite + FTS5, pesquisa web universal, segurança/consentimento, fornecedores IA (Ollama, OpenRouter, NVIDIA NIM, Gemini), impressoras 3D LAN, 3D Print Studio e áudio nativo | Concluída |
| **Fase 5** | Contexto de página do navegador integrado para IA (`page` / `selection` / `metadata`, `one_shot` / `linked`, isolamento de extração, consentimento cloud) — bump para **`1.3.0`** | Concluída |
| **Fase 6** | Automatização de GitHub Releases (`prepare-release-notes.mjs`, `build-windows.yml`, `ci.yml`, canais `alpha`/`beta`/`rc`/`prerelease`/`stable`, travas de integridade e não-sobrescrita) | Concluída |
| **Fase 7** | Consolidação da documentação em português (`README.md`, `WINDOWS_EXE_GUIDE.md`, `docs/windows-desktop.md`) | Concluída |
| **Fase 8** | Requisitos, matriz de compatibilidade (`docs/compatibility.md`), fiabilidade de `findFreePort()`, validação dos 17 ficheiros Electron e sincronização de versões nos 3 lockfiles | Concluída |
| **Fase 9** | Auditoria integral automatizada (segurança, persistência, empacotamento, documentação e 18 suites de testes sem falhas) | Concluída |
| **Fase 10** | Preparação final dos entregáveis, consolidação da checklist Windows A–E e relatório final de estado (sem alterar versão `1.3.0`) | Concluída |

---

## 2. Funcionalidades Implementadas (Âmbito v1.3.0)

- **Shell desktop Windows (Electron 35):** janela persistente multi-monitor, instância única, bandeja do sistema (*system tray*), notificações toast nativas, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, 53 handlers IPC com validação de origem.
- **IA híbrida (local e cloud):** integração opcional com **Ollama** local (deteção real, bloqueio manual, recuperação de modelos *thinking*) e adaptadores para **OpenRouter**, **NVIDIA NIM** (cloud ou LAN) e **Google Gemini**, com seletor rápido no HUD e gate de consentimento explícito para pedidos cloud sensíveis.
- **Memória persistente e conversas:** base local `node:sqlite` + FTS5 (grafo de conhecimento temporal, BM25 + semântica, deteção de contradições, WAL, `PRAGMA integrity_check` e backup verificado).
- **Pesquisa web universal:** SearXNG, Wikipedia, Brave Search, Tavily e LangSearch (REST e MCP Streamable HTTP), com proteção contra SSRF, fallback configurável e reporte estruturado de erros.
- **Navegador integrado + contexto de página (Fase 5):** `WebContentsView` isolado, partilha explícita por âmbito (`page`, `selection`, `metadata`) e modo (`one_shot`, `linked`), extração read-only em mundo isolado, redação automática de segredos, delimitação anti-injeção e persistência apenas de metadados leves nas mensagens.
- **Impressoras 3D e 3D Print Studio:** adaptadores LAN para Klipper/Moonraker, OctoPrint e Creality Stock LAN (com consentimento para descoberta e confirmações para escrita) e editor 3D Print Studio com deteção de slicers externos.
- **Configuração e segredos:** hierarquia em camadas com migração defensiva (`jarvis.config.json`) e cofre `secrets.vault.json` (AES-256-GCM; chave protegida via Windows DPAPI `dpapi-current-user`).
- **Atualizações e empacotamento:** atualizador via GitHub Releases (`electron-updater`), validação SHA-256/SHA-512, bloqueio de downgrades, confirmação explícita antes de instalar, alvos `nsis` e `portable` (`x64`) e workflows CI/Release endurecidos.

---

## 3. Testes Automatizados Executados

Os resultados abaixo refletem a verificação automatizada no ambiente de desenvolvimento **Linux x64** (Node.js 22):

- **Verificações de código e build:** `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build` + `esbuild server.ts`), `npm ci --dry-run` (raiz, `electron/` e `electron/server-runtime/`), `node scripts/verify-native-deps.mjs --check-lockfile` (15 entradas nativas validadas), `node scripts/build-electron.mjs --prepare-only --skip-root-install --skip-build` (17 ficheiros Electron + 5 dependências de produção no runtime do servidor) e `node scripts/prepare-release-notes.mjs --skip-artifacts --tag v1.3.0`.
- **Suites de testes (`npm run test:all` — 18 suites):** **293 testes executados — 292 aprovados, 0 falhas, 1 ignorado** (`optional real Ollama integration check` em `test:ai`, por ausência de daemon Ollama neste ambiente).
- **Documentação:** verificação automatizada de ligações internas e âncoras entre `README.md`, `WINDOWS_EXE_GUIDE.md`, `docs/windows-desktop.md`, `docs/compatibility.md`, `docs/WINDOWS_VALIDATION_CHECKLIST.md` e `docs/FINAL_RELEASE_STATUS.md`.

---

## 4. Limitações Conhecidas

1. **Sem validação gráfica em Windows real neste ambiente:** a compilação `.exe`, o instalador NSIS, a execução Portable, o SmartScreen, o Windows Core Audio, o DPAPI nativo, o `system tray`, as notificações toast e o Ollama Windows ainda exigem execução manual num PC Windows 10/11 x64.
2. **Executáveis não assinados (Authenticode):** sem certificado de assinatura configurado (`WIN_CSC_LINK`), o Windows Defender SmartScreen apresenta aviso em downloads da Internet; o utilizador deve validar o hash em `SHA256SUMS.txt`.
3. **Apenas Windows x64:** não existem builds nativos `arm64`, `ia32`, Linux ou macOS em `electron/electron-builder.yml`.
4. **Portabilidade de `secrets.vault.json`:** chaves API encriptadas com DPAPI (`dpapi-current-user`) estão vinculadas à conta de utilizador e ao PC Windows onde foram guardadas; ao mover uma pasta Portable para outro PC/utilizador, as chaves têm de ser reintroduzidas.
5. **Observações menores (não bloqueantes) da Fase 9:** fallbacks de versão em código não atingidos em runtime real (`electron/ipc-handlers.cjs:63`, `electron/updater.cjs:258,518`), aviso informativo do Vite sobre `__dirname` em `vite.config.ts:97`, aviso de tamanho de bundle JS (`dist/assets/index-*.js`) e depreciação transitiva de `node-domexception@1.0.0`.
6. **Integrações *Planned* na UI:** serviços listados como **Planned** na Central de Integrações (Discord, Telegram, WhatsApp, Gmail, Google Calendar, Google Drive, GitHub, GitLab, Spotify, YouTube, Home Assistant e n8n) ainda não estão implementados.

---

## 5. Validações Pendentes no Windows

Todos os cenários pendentes estão estruturados por etapas (**A. Instalação**, **B. IA**, **C. Funcionalidades**, **D. Atualizações e dados** e **E. Distribuição**) em [`docs/WINDOWS_VALIDATION_CHECKLIST.md`](./WINDOWS_VALIDATION_CHECKLIST.md). **Todos permanecem marcados como `Não testado`** até execução manual em Windows 10/11 x64.

---

## 6. Requisitos para Publicar uma Versão

Para gerar e publicar oficialmente os instaladores **`Jarvis-Setup-1.3.0-x64.exe`** e **`Jarvis-Portable-1.3.0-x64.exe`**:

1. Concluir a ronda manual em [`docs/WINDOWS_VALIDATION_CHECKLIST.md`](./WINDOWS_VALIDATION_CHECKLIST.md) (ou disparar primeiro `workflow_dispatch` em `.github/workflows/build-windows.yml` para obter os artefactos de teste sem criar release pública).
2. Confirmar paridade de versão (`1.3.0`) em `package.json`, `electron/package.json`, `electron/server-runtime/package.json`, respetivos lockfiles e entrada `## [1.3.0]` em `CHANGELOG.md`.
3. *(Opcional)* Configurar os secrets `WIN_CSC_LINK` e `WIN_CSC_KEY_PASSWORD` no repositório GitHub caso se pretenda assinatura Authenticode.
4. Criar e enviar a tag Git `v1.3.0` (`git tag v1.3.0 && git push origin v1.3.0`). O workflow `build-windows.yml` compila em `windows-latest`, executa `scripts/test-windows-release.ps1`, valida checksums, `latest.yml`, `*.blockmap`, `release-env.json` e `release-notes.md`, e publica a release sem sobrescrever releases já publicadas.

*(Nenhuma tag, commit, push ou release foi executada nesta Fase 10.)*

---

## 7. Próximos Trabalhos Futuros (Fora do Âmbito Atual)

Os seguintes tópicos estão **explicitamente reservados para ciclos futuros** e **não** foram iniciados na v1.3.0:

- Integração do **Magnitude**.
- Gestão nativa e automatizada de modelos locais.
- Assinatura digital Authenticode para eliminar avisos do SmartScreen.
- Suporte nativo a **Windows ARM64** (se necessário).
- Implementação das integrações de terceiros atualmente listadas como **Planned**.
- Otimizações de code-splitting do bundle frontend e migração de `__dirname` em `vite.config.ts`.
