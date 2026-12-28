# Jarvis v1.4.0 — Playbook e Checklist Final de Validação Real no Windows 10/11

**Versão alvo:** `1.4.0`  
**Artefactos oficiais:** `Jarvis-Setup-1.4.0-x64.exe` e `Jarvis-Portable-1.4.0-x64.exe`  
**Estado global da validação Windows:** **Não testado** *(a executar em Windows 10/11 x64 real)*

> **Regra obrigatória:** Preencha **Resultado observado** e atualize **Estado** (`Não testado` → `Aprovado` ou `Falhado`) **apenas** após executar realmente cada teste num computador Windows 10/11 x64. Nunca marque itens como aprovados com base em testes Linux ou simulações/mocks. O Jarvis **não** pode ser declarado pronto para lançamento antes de concluir esta ronda real.

**Hardware de referência desta ronda (Windows 11 x64):**
- **Sistema operativo / build:** `Windows 11 x64 — Build ________________`
- **CPU:** `Intel Core i5-13400F`
- **GPU:** `NVIDIA GeForce RTX 3060 12 GB VRAM`
- **RAM / Disco:** `32 GB DDR5 5600 / SSD NVMe`
- **Build ID testado:** `____________________________`
- **Data / responsável:** `____________________________`

---

## 0. Preparação, Limitação do Ambiente Linux e Comandos PowerShell

### Limitação de build no ambiente atual
- A auditoria e preparação prévia decorreram em **Linux (`x86_64`)**. O comando `npm run build:electron:prepare` valida a compilação React (`dist/`), o servidor (`dist-server/server.mjs`), a paridade `1.4.0`, a segurança de `preload.cjs` e os 5 pacotes runtime em `electron/server-runtime/`, **mas os instaladores Windows reais (`Jarvis-Setup-1.4.0-x64.exe` e `Jarvis-Portable-1.4.0-x64.exe`) têm de ser compilados diretamente no Windows 11 x64** (ou no workflow `.github/workflows/build-windows.yml` em `windows-latest`), onde o `electron-builder` executa nativamente sobre os binários NSIS/WinCodeSign sem bloqueios de sandbox.

### Comandos PowerShell exatos (Windows 11 x64)
Execute na raiz do repositório em **PowerShell** (compatível com PowerShell 5.1 e 7+):

```powershell
# 1. Validar versão Node (>=22), bindings nativos win32/x64, código TypeScript e suites base
node -v
npm.cmd ci --include=optional
npm.cmd --prefix electron ci
node scripts/verify-native-deps.mjs --check-lockfile --platform win32 --arch x64
npm.cmd run lint
npm.cmd run test:all

# 2. Gerar os instaladores Windows NSIS + Portable (sem publicar) e calcular SHA256SUMS.txt
npm.cmd run build:win

# 3. Smoke test automatizado Windows (NSIS silencioso, /api/health, canary upgrade, uninstall, Portable)
powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-release.ps1

# 4. Sondas não-destrutivas de pré-validação (GPU RTX 3060, Ollama, Voz Offline, ficheiros)
powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-validation-probes.ps1

# 5. Recolha de diagnósticos sanitizados (não destrutiva, sem segredos, sem downloads)
powershell -ExecutionPolicy Bypass -File .\scripts\collect-windows-diagnostics.ps1
```

*(Quando o Jarvis já estiver em execução local e souber a porta em `/api/health`, pode acrescentar `-ApiBaseUrl "http://127.0.0.1:3000"` aos scripts de sonda/diagnóstico.)*

---

## A. Instalação e Primeiro Arranque

### A1. Instalador NSIS (`Jarvis-Setup-1.4.0-x64.exe`)
- **Procedimento:** Confirmar SHA-256 em `electron\dist-installer\SHA256SUMS.txt`. Executar `Jarvis-Setup-1.4.0-x64.exe` com conta padrão (sem admin; `perMachine: false`, `asInvoker`). No alerta Windows SmartScreen (*build unsigned*), escolher *Mais informações → Executar mesmo assim* e concluir instalação na pasta padrão (`%LOCALAPPDATA%\Programs\Jarvis\`).
- **Resultado esperado:** Instalação conclui sem Node.js, Git, Python ou elevação UAC; aplicação arranca pelo atalho.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A2. Versão Portable (`Jarvis-Portable-1.4.0-x64.exe`)
- **Procedimento:** Copiar `Jarvis-Portable-1.4.0-x64.exe` para uma pasta com permissão de escrita (ex.: `C:\Users\<utilizador>\Desktop\Jarvis-Portable\`) e executar. Num segundo teste opcional numa pasta protegida/só-leitura, confirmar fallback seguro.
- **Resultado esperado:** Sem instalação prévia. Em pasta gravável cria `<PastaDoExecutável>\Jarvis-Data\`; em pasta só-leitura faz fallback limpo para `%APPDATA%\Jarvis\data\`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A3. Atalhos e Instância Única
- **Procedimento:** Após instalação NSIS, validar atalhos no **Ambiente de Trabalho** e **Menu Iniciar** (`Jarvis`), ícone `icon.ico` e tentar abrir uma segunda instância com o Jarvis já aberto.
- **Resultado esperado:** Ícones corretos e segunda tentativa foca a janela existente sem duplicar processo backend/Electron.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A4. Permissões e Isolamento de Rede (`127.0.0.1`)
- **Procedimento:** Com conta padrão Windows e Firewall ativo, confirmar com `Get-NetTCPConnection -State Listen` (ou `collect-windows-diagnostics.ps1`) em que endereço o Jarvis escuta quando *LAN Companion* está desligado.
- **Resultado esperado:** Escuta apenas em `127.0.0.1` (sem `0.0.0.0`), zero prompts UAC ou alertas inesperados de Firewall em modo loopback.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A5. Primeiro Arranque e Telemetria de Hardware Real
- **Procedimento:** Iniciar com perfil limpo (`%APPDATA%\Jarvis\data\` ou `Jarvis-Data\` vazio). Observar splash, deteção de CPU (`i5-13400F`), RAM (`32 GB`), GPU (`NVIDIA RTX 3060 12 GB`) e onboarding.
- **Resultado esperado:** `/api/health` devolve `version: "1.4.0"` e `memoryEngine: "sqlite-fts5"`; telemetria mostra valores reais da máquina; onboarding conclui mesmo sem Ollama ou chaves cloud.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## B. Ollama (RTX 3060 12 GB VRAM), Multimodais & Providers de IA

> **Regra:** Não descarregar modelos automaticamente durante a validação. Utilizar modelos já instalados localmente ou transferidos manualmente pelo utilizador com conhecimento explícito.

### B1. Ollama (deteção, modelos instalados e ciclo de vida)
- **Procedimento:** (1) Com Ollama parado, abrir **AI Control → Refresh**. (2) Iniciar `ollama serve` / Ollama desktop e clicar novamente em **Refresh**. (3) Comparar lista apresentada no Jarvis com `ollama list` em PowerShell.
- **Resultado esperado:** Offline quando parado (zero badges falsos); Running quando ativo; lista exatamente os modelos instalados sem descarregar nenhum modelo automaticamente.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B2. Uso real da RTX 3060 12 GB, RAM, VRAM e `/api/ps`
- **Procedimento:** Em PowerShell executar `nvidia-smi` antes e durante uma geração com modelo local (ex.: `7B–9B Q4`). Em paralelo consultar `Invoke-RestMethod http://127.0.0.1:11434/api/ps` e verificar a UI **AI Control / System Metrics** no Jarvis.
- **Resultado esperado:** `size_vram` em `/api/ps` e `nvidia-smi` sobem conforme peso do modelo dentro dos 12 GB VRAM (sem ficar preso em CPU quando cabe na RTX 3060); métricas do Jarvis batem certo com `nvidia-smi` e RAM usada.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B3. Modelos Multimodais Locais (Visão)
- **Procedimento:** Selecionar um modelo multimodal já instalado no Ollama (ex.: `qwen2.5vl`, `llama3.2-vision` ou `llava`), enviar uma imagem PNG local no chat com instrução de descrição objetiva de texto/elementos visíveis.
- **Resultado esperado:** Modelo multimodal processa a imagem localmente na RTX 3060 e responde com referência real ao conteúdo da imagem, identificando `providerId: ollama` e o nome exato do modelo no rodapé.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B4. Janela de Contexto, Erros OOM e Ausência de Fallback Silencioso Cloud
- **Procedimento:** (1) Enviar prompt dentro do contexto configurado (ex.: `8192` tokens) e confirmar resposta normal. (2) Forçar cenário de pressão/OOM (ex.: selecionar modelo >12 GB VRAM ou contexto muito elevado como `65536` numa sessão exigente) e também bloquear um modelo inexistente em modo **Manual**.
- **Resultado esperado:** Erros OOM ou `not_installed`/`model_not_found` são apresentados de forma explícita e acionável; a aplicação **não** fecha nem trava; **nunca** faz fallback silencioso para OpenRouter/Gemini/NVIDIA cloud.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B5. Bloqueio Manual, Recuperação Thinking e Cancelamento
- **Procedimento:** Em modo **Manual**, selecionar modelo local (ex.: `qwen3.5:4b`/`9b`), reiniciar o Jarvis e enviar: (1) `"Reply with OK"`; (2) pedido longo de 1000+ palavras clicando **Cancel** a meio da geração.
- **Resultado esperado:** Modelo selecionado persiste após reinício; modelos *thinking* não devolvem balões vazios; **Cancel** aborta o stream Ollama imediatamente (`ollama ps` / GPU liberta), reativa o compositor e não sobrepõe respostas atrasadas.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B6. OpenRouter, NVIDIA NIM e Google Gemini
- **Procedimento:** Em **Settings → API Keys & Secrets**, configurar chaves reais (ou de teste) para OpenRouter, NVIDIA NIM e Gemini. Testar conectividade em **AI Control**, envio em streaming no chat e erro intencional com chave inválida.
- **Resultado esperado:** Chaves nunca aparecem em texto limpo após guardar nem em logs; erros 401/rede são claros; seletor HUD (`All`, `Ollama`, `OpenRouter`, `NVIDIA NIM`, `Gemini`) e rodapé mostram o modelo exato servido.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B7. Pesquisa Web vs Telemetria Local
- **Procedimento:** Com autorização externa ativa, testar: (1) pergunta atual (`"Previsão do tempo para amanhã no Porto"`); (2) pergunta de telemetria (`"Resume o estado atual da CPU, RAM e GPU"`).
- **Resultado esperado:** Pergunta atual faz pesquisa web real com fontes clicáveis; pergunta de telemetria local responde com os dados reais da máquina (i5-13400F / 32 GB / RTX 3060) **sem** disparar pesquisa externa.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## C. Funcionalidades Core (Chat, Memória, Config, Browser e Consentimento)

### C1. Conversas e Persistência
- **Procedimento:** Criar múltiplas conversas, enviar mensagens, alternar separadores, reiniciar o Jarvis e verificar ordem, títulos e rodapés (`providerId`, modelo).
- **Resultado esperado:** Histórico integral preservado após reinício, sem duplicados ou corrupção.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C2. Memória (`SQLite + FTS5`)
- **Procedimento:** Guardar factos/preferências em PT-PT com acentuação (`"João mora em Guimarães"`), pesquisar na vista **Memory**, reiniciar o Jarvis e repetir a pesquisa.
- **Resultado esperado:** Pesquisa FTS5 devolve os registos exatos após reinício sem erros SQLite.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C3. Configurações e Preferências
- **Procedimento:** Alterar idioma, preferências de navegador (`contextSharingDefault`, `maxContextChars`, `autoRefreshLocal`), política de IA e definições de voz; fechar e reabrir o Jarvis.
- **Resultado esperado:** Todos os campos persistem em `config\jarvis.config.json` sem reversão ao reiniciar.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C4. Navegador Integrado (`WebContentsView`)
- **Procedimento:** Abrir o navegador nativo, abrir/fechar separadores, carregar página HTTPS pública, usar Back/Forward/Reload e tentar navegar para `javascript:alert(1)` e `file:///C:/Windows/win.ini`.
- **Resultado esperado:** Navegação fluida e isolada no Electron; esquemas perigosos bloqueados com mensagem clara.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C5. Contexto do Navegador (Fase 5)
- **Procedimento:** Testar **"Share Active Page with Jarvis"** e **"Usar página aberta"** nos âmbitos `metadata`, `selection` (com e sem seleção) e `page`, e modos `one_shot` e `linked`. Mudar de URL para validar deteção *stale* e testar `autoRefreshLocal`.
- **Resultado esperado:** Sem extração antes de confirmar; `selection` sem texto não cai silenciosamente para `page`; `metadata` não injeta JS; estado *stale* sinalizado; `autoRefreshLocal` nunca atualiza automaticamente para destinos cloud.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C6. Consentimento Cloud e Redação PII
- **Procedimento:** Anexar contexto contendo string simulada de email/chave API fictícia e enviar para fornecedor cloud com consentimento ativo. Testar **Cancelar** e **Autorizar**.
- **Resultado esperado:** Pedido pausa até decisão explícita; cancelar impede qualquer envio externo; autorizar envia apenas após redação aplicada.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C7. Impressoras 3D (LAN)
- **Procedimento:** Autorizar descoberta LAN em **Settings** (Klipper/Moonraker, OctoPrint ou Creality Stock LAN), verificar estado e tentar comando de escrita (ou validar estado offline/erro limpo sem impressora física ligada).
- **Resultado esperado:** Zero tráfego LAN antes de consentimento; comandos de escrita exigem aprovação; ausência de impressora não gera exceções nem bloqueia a UI.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C8. 3D Print Studio
- **Procedimento:** Abrir **3D Print Studio**, verificar mesa 3D, perfis, catálogo e deteção real de slicers Windows (PrusaSlicer / OrcaSlicer / Bambu Studio / Cura).
- **Resultado esperado:** Canvas Three.js renderiza sem erros WebGL/consola; estado dos slicers reflete exatamente o sistema.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C9. Mixer de Áudio Nativo Windows (`audio-mixer.cjs`)
- **Procedimento:** Abrir vista/controlos de áudio no Jarvis enquanto outro programa reproduz som (ex.: browser ou leitor multimédia), ajustar volume/mute da sessão e fechar o Jarvis.
- **Resultado esperado:** Lista sessões Core Audio reais sem travar e não deixa processos `powershell.exe` órfãos após encerrar o Jarvis.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C10. Notificações e System Tray
- **Procedimento:** Fechar/minimizar para o System Tray, acionar notificação toast nativa (ex.: lembrete do Calendário), restaurar janela pelo ícone e encerrar por **Quit Jarvis**.
- **Resultado esperado:** Toast Windows entregue, janela restaura normalmente e **Quit** encerra processo principal, backend Node e Ollama gerido (se iniciado pelo Jarvis).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## D. Atualizações, DPAPI, Backups e Desinstalação

### D1. Atualização NSIS (`electron-updater`)
- **Procedimento:** Em instalação NSIS, abrir **Settings → Updates → Check for Updates**. Validar comportamento *up-to-date* ou verificação de `latest.yml` + `SHA256SUMS.txt`, bloqueio de downgrade e confirmação explícita antes de `quitAndInstall`.
- **Resultado esperado:** Aceita apenas URLs HTTPS oficiais, valida SHA-256/SHA-512, bloqueia downgrades e não reinicia sem confirmação.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D2. Atualização Portable
- **Procedimento:** Em modo Portable, abrir **Settings → Updates** e clicar em **Check for Updates**.
- **Resultado esperado:** Indica claramente que builds Portable não fazem atualização automática *in-place* e mostra ligação para GitHub Releases preservando `Jarvis-Data\`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D3. Preservação de Dados em Upgrade NSIS / Portable
- **Procedimento:** Criar conversas, memórias, documentos Workspace, tarefas e eventos. Reexecutar o instalador NSIS por cima da instalação existente (ou substituir o `.exe` Portable mantendo `Jarvis-Data\`).
- **Resultado esperado:** Zero perda de conversas, `jarvis-memory.sqlite`, `jarvis.config.json`, `productivity.json`, `content-seo.json`, `inbox.json` ou `recordings/`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D4. DPAPI (`secrets.vault.json`)
- **Procedimento:** Guardar chave API, reiniciar o Jarvis na mesma conta Windows e confirmar funcionamento. Opcionalmente testar cópia de `secrets.vault.json` para outra conta/PC Windows.
- **Resultado esperado:** Mesma conta desencripta via DPAPI (`dpapi-current-user`); noutra conta/PC não expõe chaves e pede reintrodução limpa.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D5. Backups e Exportação Sanitizada
- **Procedimento:** Acionar backup SQLite e exportação de configuração; inspecionar os ficheiros gerados na pasta `backups\`.
- **Resultado esperado:** Backup SQLite íntegro; exportação JSON nunca contém chaves API, tokens Telegram nem segredos em texto limpo.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D6. Desinstalação Limpa (Preservação de Dados)
- **Procedimento:** Desinstalar versão NSIS em *Definições do Windows → Aplicações Instaladas* e verificar `%APPDATA%\Jarvis\data\`.
- **Resultado esperado:** Executável e atalhos removidos; dados do utilizador em `%APPDATA%\Jarvis\data\` permanecem intactos (`deleteAppDataOnUninstall: false`).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## E. Distribuição (Maintainer / GitHub Actions)

### E1. Workflow `.github/workflows/build-windows.yml`
- **Procedimento:** Executar `workflow_dispatch` (ou tag `v1.4.0` quando autorizado) em `windows-latest`.
- **Resultado esperado:** Passam `npm ci --include=optional`, `verify-native-deps.mjs`, `lint`, `build`, `test:all`, `build-electron.mjs`, `test-windows-release.ps1` e `prepare-release-notes.mjs`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### E2. Artefactos e Checksums (`SHA256SUMS.txt`, `latest.yml`, `*.blockmap`)
- **Procedimento:** Comparar hashes em PowerShell (`Get-FileHash .\Jarvis-Setup-1.4.0-x64.exe -Algorithm SHA256` e `Get-FileHash .\Jarvis-Portable-1.4.0-x64.exe -Algorithm SHA256`) contra `SHA256SUMS.txt`, e verificar `version: 1.4.0` em `latest.yml`.
- **Resultado esperado:** Correspondência exata SHA-256, `latest.yml` com SHA-512 válido e ficheiros `*.blockmap` não vazios.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## F. Verificação Automatizada Local em Windows PowerShell

- [ ] `npm.cmd run lint`
- [ ] `npm.cmd run build`
- [ ] `npm.cmd run test:all`
- [ ] `powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-release.ps1` *(após `npm.cmd run build:win`)*
- [ ] `powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-validation-probes.ps1`
- [ ] `powershell -ExecutionPolicy Bypass -File .\scripts\collect-windows-diagnostics.ps1`

---

## G. Gravação e Captura de Ecrã Nativa (`ScreenRecorder`)

> **Estado:** **Não testado em Windows real** *(executar em Windows 10/11 x64 antes de qualquer decisão de lançamento)*.

### G1. Seleção de fontes, privacidade e setup multi-monitor
- **Procedimento:** Abrir **Capture**. Confirmar que nenhuma miniatura é capturada antes de clicar **Load Sources**. Clicar **Load Sources**, alternar **All / Screens / Windows** (testar com 2 monitores ou alteração de escala DPI se aplicável).
- **Resultado esperado:** Lista correta de monitores/janelas sem captura silenciosa prévia.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G2. Gravação WebM (VP9/VP8 + Opus), Microfone, Áudio Sistema (WASAPI) e Pausa
- **Procedimento:** Selecionar ecrã, testar **Preview Source**, iniciar **Start Recording** com microfone + áudio do sistema ativos: gravar 5s → **Pause** (5s) → **Resume** (5s) → **Stop & Save**. Repetir numa janela individual e também com microfone desligado/ausente.
- **Resultado esperado:** Indicador **REC** no topo, sidebar e Tray; duração exclui pausa (~10s); áudio WASAPI funciona em ecrã completo (limitação por janela documentada); ausência de microfone não provoca crash.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G3. Captura PNG, Biblioteca, Exportação e Eliminação Confirmada
- **Procedimento:** Testar **Capture PNG**, pré-visualizar PNG e WebM na biblioteca, renomear (tentar `CON` ou `/` para confirmar sanitização), usar **Export** e **Show in Folder**, e eliminar apenas com confirmação **Confirm Delete**.
- **Resultado esperado:** PNG e WebM abrem no Fotos / VLC / Media Player; exportação preserva original; eliminação exige 2.º passo explícito.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G4. Encerramento Seguro durante Gravação (Janela e Tray Quit)
- **Procedimento:** Com gravação ativa há 5s: (1) clicar no `X` da janela principal; (2) clicar **Quit Jarvis** na Tray. Testar **Keep Recording** e **Stop & Save Recording**.
- **Resultado esperado:** Aviso nativo pergunta antes de encerrar; *Keep Recording* mantém gravação intacta; *Stop & Save* faz flush final do `MediaRecorder` sem perder o último segmento.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G5. Recuperação de `.part` e Nota de Reprodução WebM (`EBML Cues`)
- **Procedimento:** Verificar que um `.part` órfão válido (ex.: simulado por encerramento abrupto controlado em perfil de teste) aparece em *Pending Recovery Files* sem ser apagado automaticamente, clicar **Recover / Finalize** e reproduzir o `.webm`.
- **Resultado esperado:** `.part` recuperado e reproduzido no VLC/Media Player (nota conhecida: `MediaRecorder` sem FFmpeg pode omitir duração/seek `EBML Cues` em alguns leitores Windows); extensões incompatíveis bloqueadas ao exportar.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## H. Voz Offline (Whisper.cpp & Piper — Estritamente sem Edge TTS)

> **Regra obrigatória:** Não utilizar Edge TTS em nenhum teste. Não descarregar modelos ou binários automaticamente; colocar previamente os binários (`whisper-cli.exe` / `piper.exe`) e ficheiros de modelo em `%LOCALAPPDATA%\Jarvis\bin\` ou `<DataDir>\models\voice\`.

### H1. Deteção de Binários e Variantes CLI (`whisper.cpp`, `piper`, `espeak-ng`)
- **Procedimento:** Abrir **Voice / Settings → Voice** com e sem `whisper-cli.exe`, `piper.exe` (`rhasspy/piper` ou `OHF-Voice/piper1-gpl`) e `espeak-ng.exe` presentes. Executar `collect-windows-diagnostics.ps1`.
- **Resultado esperado:** Jarvis deteta corretamente os executáveis presentes (`--help` e `--version` de Piper, incluindo requisito >=1.5 quando aplicável), não referencia Edge TTS e reporta estado real em falta quando ausentes.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### H2. Microfone Windows e Contrato WAV PCM 16 kHz Mono 16-bit LE
- **Procedimento:** Selecionar entrada de microfone Windows no Jarvis, gravar uma frase curta (3–5s) para STT e validar que o áudio convertido para `whisper-cli` cumpre `WAV PCM 16 kHz mono 16-bit` (e rejeita formatos/sample-rates incompatíveis).
- **Resultado esperado:** Captura funcional do microfone Windows; validação WAV impede envio de buffers corrompidos ou inválidos ao `whisper-cli`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### H3. Transcrição STT (`whisper.cpp`) e Privacidade `persistTranscripts: false`
- **Procedimento:** Falar frase clara com termo distintivo (ex.: `"TESTE-VOZ-PRIVADO-99"`): (1) com `persistTranscripts: true`; (2) com `persistTranscripts: false`, incluindo comando de voz que acione uma aprovação Nível 2 ou consentimento cloud. Reiniciar e inspecionar `jarvis-store.json`, aprovações e `jarvis-memory.sqlite`.
- **Resultado esperado:** Transcrição precisa em PT/EN; com `persistTranscripts: false`, nenhuma cópia integral da frase aparece persistida em mensagens, aprovações ou memória em disco após reinício.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### H4. Síntese TTS Offline (`piper` e `espeak-ng`), Seleção de Modelo e Cancelamento
- **Procedimento:** Selecionar um modelo Piper local (e testar fallback `espeak-ng` ou `web-speech` offline), ajustar velocidade (`lengthScale`), gerar resposta falada e testar **Cancel** a meio de uma síntese longa; confirmar com Gestor de Tarefas que não ficam processos `whisper-cli.exe`/`piper.exe` pendurados (`taskkill /PID /T /F`).
- **Resultado esperado:** Áudio reproduzido nitidamente; modelo selecionado persiste após reinício; **Cancel** termina o processo filho Windows imediatamente sem processos órfãos.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### H5. Operação 100% Offline (Rede Desligada)
- **Procedimento:** Desligar Wi-Fi e cabo Ethernet do PC Windows. Repetir ciclo completo: Microfone → Whisper.cpp STT → Ollama local (RTX 3060) → Piper TTS.
- **Resultado esperado:** Fluxo integral funciona sem acesso à internet e sem qualquer dependência de Edge TTS ou APIs cloud.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## I. Browser Agent no Electron Real (Fase 4)

### I1. Captura de Viewport e Precisão de Coordenadas com DPI Windows (100% vs 125%/150%)
- **Procedimento:** No browser nativo (`WebContentsView`), abrir página de teste local ou HTML simples com botões em cantos/posições conhecidas. Testar primeiro com escala Windows a **100%** e repetir com **125% ou 150%** em *Definições de Ecrã*. Pedir ao Browser Agent para capturar viewport e clicar num botão alvo.
- **Resultado esperado:** Screenshot reflete o viewport real (sem área preta/cortada); clique acerta exatamente no botão tanto a 100% como a 125%/150% DPI.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### I2. Navegação, Digitação e Bloqueio de Campos de Palavra-Passe
- **Procedimento:** Executar run do Browser Agent com navegação, scroll, digitação em `<input type="text">` e tentar fazê-lo escrever num campo `<input type="password">`.
- **Resultado esperado:** Navegação e digitação normal funcionam passo-a-passo; tentativa em campo `password` é bloqueada por política de segurança antes de executar.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### I3. Aprovações Nível 2/3, Concessão HMAC, Single-Use e Anti-Stale
- **Procedimento:** (1) Acionar ação sujeita a aprovação Nível 2/3 no Browser Agent e aprovar na UI. (2) Verificar que a ação executa apenas após aprovação (grant HMAC). (3) Tentar reutilizar o mesmo token/grant via chamada API direta (*replay*) e validar rejeição. (4) Alterar manualmente o URL/separador (`origin` / `navigationRevision`) entre a captura e a aprovação para testar bloqueio *stale*.
- **Resultado esperado:** Sem execução antes de aprovar; *replay* de token bloqueado; navegação *stale* (origem ou revisão alterada) rejeitada com erro claro sem clicar na página nova.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### I4. Emergency Stop, Recovery Grant Assinado, Cancelamento e Anti-Execução Não Autorizada
- **Procedimento:** (1) Iniciar run multi-passo e clicar **Emergency Stop** a meio. (2) Tentar lançar novo run ou ação IPC enquanto bloqueado. (3) Executar desbloqueio com *recovery grant* assinado e verificar retoma normal. (4) Testar botão **Cancel** num run ativo.
- **Resultado esperado:** **Emergency Stop** trava imediatamente qualquer passo pendente e devolve HTTP `423` a novos runs até recovery grant válido; **Cancel** encerra o run limpo; nenhuma ação corre via IPC sem validação de origem/autorização.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## J. Módulos de Produtividade, Conteúdo, Inbox e Limitações (Fases 6–7)

### J1. Workspace & Autosave (`productivity.json`)
- **Procedimento:** Criar um **Space** e uma **Folder**, criar dois documentos (`Doc A` e `Doc B`), escrever em `Doc A` e trocar imediatamente para `Doc B` antes do timer de autosave; criar revisão manual (**Save Revision**), editar texto e restaurar revisão anterior; tentar apagar e validar modal de confirmação. Reiniciar o Jarvis.
- **Resultado esperado:** Troca de documento faz *flush* imediato sem perder texto de `Doc A`; revisão restaura conteúdo exato; delete exige confirmação explícita; tudo sobrevive ao reinício.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### J2. Projects, Subtarefas e Deteção de Ciclos
- **Procedimento:** Criar Projeto, Tarefa A e Tarefa B (como subtarefa ou dependente de A via `dependsOn`). Tentar criar dependência circular (`A depende de B` quando `B depende de A`).
- **Resultado esperado:** Subtarefas e dependências válidas funcionam; dependência circular é rejeitada explicitamente pelo backend sem corromper `productivity.json`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### J3. Calendar, Recorrência, Conflitos e Lembretes no Servidor
- **Procedimento:** Criar evento recorrente e segundo evento sobreposto para testar aviso de conflito. Criar evento com lembrete para `daqui a 1–2 minutos` e aguardar com o Jarvis aberto.
- **Resultado esperado:** Conflito de horário assinalado; `reminder-scheduler` dispara lembrete pendente na UI e notificação toast nativa do Windows; clicar **Acknowledge** impede repetição após reinício.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### J4. Content & SEO
- **Procedimento:** (1) Criar projeto/asset de conteúdo e gerar rascunho IA (respeitando política local vs cloud). (2) Executar auditoria SEO a uma página pública válida e testar bloqueio SSRF contra `http://127.0.0.1:11434/` e `http://169.254.169.254/`. (3) Testar exportação e **Save to Workspace**.
- **Resultado esperado:** Geração IA respeita política ativa; endereços loopback/privados bloqueados por anti-SSRF + limite de tamanho HTML aplicado; exportação e cópia para Workspace funcionam.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### J5. Omnichannel Inbox & Telegram Bot API (Inbound + Outbound)
- **Procedimento:** Configurar canal Telegram em **Inbox** usando token de Bot de teste (armazenado via Secrets Vault, nunca em `inbox.json`). (1) Enviar mensagem para o bot no Telegram e acionar **Poll** (`getUpdates`). (2) Redigir resposta no Jarvis, confirmar criação de rascunho/aprovação Nível 2 e aprovar envio real (**Send**). (3) Inspecionar `inbox.json` e `diagnostics-report.json`.
- **Resultado esperado:** Mensagem recebida via `getUpdates`; envio real exige aprovação explícita Nível 2; bot token nunca aparece em `inbox.json`, respostas API ou diagnósticos.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### J6. Email IMAP/SMTP — Limitação Explícita na v1.4.0
- **Procedimento:** Abrir configuração de canal **Email IMAP/SMTP** no Inbox, introduzir host/porta/password de teste, testar ligação (**Test Connection**) e tentar enviar mensagem.
- **Resultado esperado (comportamento honesto implementado na v1.4.0):** A build local-first `1.4.0` guarda a password no Secrets Vault e o descritor de servidor, mas **não possui transporte socket IMAP/SMTP ao vivo ativo** sem relay/OAuth externo; `Test Connection` reporta explicitamente que o transporte IMAP/SMTP ao vivo está desativado na v1.4.0 e `Send` falha fechado (`ok: false`) sem simular envio falso.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## K. Procedimentos de Instalação, Atualização e Recuperação de Falhas

### K1. Recuperação de Ficheiro JSON Corrompido e Modo `degradedReadOnly`
1. **Sintoma:** Aviso na UI ou log indicando `degradedReadOnly` ou falha de leitura em `productivity.json`, `content-seo.json`, `inbox.json`, `jarvis.config.json` ou `recordings.json`.
2. **Garantia do Jarvis:** O ficheiro original **nunca** é apagado nem sobrescrito silenciosamente; é preservada cópia `*.corrupt.<timestamp>.bak` na mesma diretoria.
3. **Recuperação:**
   - Fechar o Jarvis por completo (**Quit Jarvis** no Tray).
   - Executar `powershell -ExecutionPolicy Bypass -File .\scripts\collect-windows-diagnostics.ps1` para inventariar os ficheiros `*.corrupt*` e `.bak`.
   - Inspecionar o `.corrupt.*.bak` (editor JSON/texto), corrigir ou restaurar um backup anterior de `backups\`, guardar como o nome ativo (`jarvis.config.json`, `productivity.json`, etc.) e reabrir o Jarvis.

### K2. Recuperação de Gravações `.part` Órfãs
1. Se o PC desligar durante uma gravação, o ficheiro `.part` permanece em `<DataDir>\recordings\`.
2. Abrir **Capture → Pending Recovery Files** no Jarvis e usar **Recover / Finalize** (ou copiar primeiro o `.part` para backup manual antes de tentar finalizar).

### K3. Recuperação de Lock Emergency Stop
1. Se o Browser Agent ficar bloqueado com estado `locked` (HTTP `423`), cancelar tarefas ativas, rever logs/último passo na UI e acionar desbloqueio explícito com *recovery grant* assinado na consola de segurança/Browser Agent.

### K4. Recuperação de Instalação / Downgrade / Portable
- **NSIS:** Para reparar executáveis mantendo todos os dados, executar novamente `Jarvis-Setup-1.4.0-x64.exe` sobre `%LOCALAPPDATA%\Programs\Jarvis\`. Nunca apagar `%APPDATA%\Jarvis\data\` (fazer cópia de segurança prévia para outra pasta antes de alterações manuais).
- **Portable:** Antes de substituir `Jarvis-Portable-1.4.0-x64.exe`, copiar integralmente a pasta `Jarvis-Data\` adjacente para cópia de segurança.

### K5. Checklist de Recuperação Validada (Opcional em Perfil de Teste Isolado)
- **Procedimento:** Num perfil/diretoria de teste isolada (sem tocar nos dados reais), corromper propositadamente uma cópia de `productivity.json` e confirmar quarentena `.corrupt.*.bak` + preservação do original + retoma limpa após reposição manual.
- **Resultado esperado:** Nenhum dado apagado automaticamente; aviso claro `degradedReadOnly`; retoma total após restauro do ficheiro válido.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`
