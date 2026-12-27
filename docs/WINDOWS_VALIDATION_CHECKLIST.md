# Jarvis v1.4.0 — Checklist Final de Validação Manual no Windows

**Versão alvo:** `1.4.0`  
**Artefactos oficiais:** `Jarvis-Setup-1.4.0-x64.exe` e `Jarvis-Portable-1.4.0-x64.exe`  
**Estado global da validação Windows:** **Não testado** *(a executar numa ronda única em Windows 10/11 x64)*

> **Instrução:** Preencha os campos **Resultado observado** e atualize **Estado** (`Não testado` → `Aprovado` ou `Falhado`) apenas após executar realmente cada teste num computador Windows 10/11 x64. Não marque itens como aprovados com base apenas em testes automatizados em Linux.

**Registo da sessão de testes:**
- **Sistema operativo / build:** `____________________________`
- **CPU / RAM / GPU:** `____________________________`
- **Build ID testado:** `____________________________`
- **Data / responsável:** `____________________________`

---

## A. Instalação

### A1. Instalador NSIS (`Jarvis-Setup-1.4.0-x64.exe`)
- **Procedimento:** Executar `Jarvis-Setup-1.4.0-x64.exe` sem privilégios de administrador (`perMachine: false`, `asInvoker`). Caso o Windows SmartScreen alerte (build unsigned), confirmar o `SHA-256` em `SHA256SUMS.txt` e prosseguir via *Mais informações → Executar mesmo assim*. Concluir o assistente de instalação com pasta padrão ou personalizada.
- **Resultado esperado:** Instalação concluída sem erros e sem exigir Node.js, Git, Python ou privilégios de administrador; aplicação inicia corretamente a partir do atalho.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A2. Versão Portable (`Jarvis-Portable-1.4.0-x64.exe`)
- **Procedimento:** Copiar `Jarvis-Portable-1.4.0-x64.exe` para uma pasta com permissão de escrita (ex.: `C:\Users\<utilizador>\Desktop\Jarvis-Portable\` ou pen USB) e executar diretamente. Repetir o teste numa pasta só-leitura (se aplicável) para verificar o fallback.
- **Resultado esperado:** Execução imediata sem instalação. Em pasta gravável cria e utiliza `<PastaDoExecutável>\Jarvis-Data\`; em pasta só-leitura faz fallback limpo para `%APPDATA%\Jarvis\data\`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A3. Atalhos
- **Procedimento:** Após a instalação NSIS, verificar a criação dos atalhos no **Ambiente de Trabalho** e no **Menu Iniciar** (`Jarvis`), ícone correto e abertura de instância única (tentar abrir um segundo atalho com o Jarvis já aberto).
- **Resultado esperado:** Atalhos presentes com ícone oficial (`icon.ico`), abrem o Jarvis sem erro e a segunda tentativa foca a janela existente em vez de duplicar o processo.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A4. Permissões
- **Procedimento:** Executar com conta padrão do Windows (não administrador). Confirmar que o backend local escuta apenas em `127.0.0.1` e não dispara alertas inesperados de Firewall para utilização estritamente local.
- **Resultado esperado:** Arranque normal sem elevação UAC e sem exposição externa não autorizada.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### A5. Primeiro arranque
- **Procedimento:** Iniciar o Jarvis com perfil limpo. Observar o ecrã de carregamento/splash, a deteção de hardware (CPU, RAM, GPU/VRAM) e o assistente de configuração inicial.
- **Resultado esperado:** Backend local responde a `/api/health`, assistente inicial apresenta dados reais do computador (sem valores fictícios) e permite concluir a configuração mesmo sem Ollama ou chaves cloud.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## B. IA

### B1. Ollama (deteção e ciclo de vida)
- **Procedimento:** Com o Ollama parado, abrir **AI Control** e clicar em **Refresh**. De seguida iniciar `ollama serve` (ou a app Ollama) e clicar novamente em **Refresh**.
- **Resultado esperado:** Quando parado mostra **Offline** com mensagem clara (sem badges falsos). Quando ativo mostra **Running**, lista os modelos realmente instalados e reflete modelos carregados em VRAM via `/api/ps`. Não descarrega modelos automaticamente.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B2. Modelo local (bloqueio manual, recuperação thinking e cancelamento)
- **Procedimento:** Definir modo **Manual**, selecionar um modelo local (ex.: `qwen3.5:4b` ou `qwen3.5:9b`), reiniciar a app e enviar: (1) `"Reply with OK"`; (2) um pedido longo e testar o botão **Cancel** a meio; (3) bloquear um nome de modelo inexistente.
- **Resultado esperado:** O modelo selecionado mantém-se bloqueado após reinício; modelos *thinking* não devolvem balões vazios (tentativa única de recuperação com `think: false`); não ocorrem cancelamentos falsos; **Cancel** limpa o estado e reativa o campo de texto; modelo inexistente reporta `not_installed` / `model_not_found` sem fallback silencioso.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B3. OpenRouter
- **Procedimento:** Guardar uma chave API de teste em **Settings → API Keys & Secrets**, testar conectividade em **AI Control** e enviar uma mensagem em modo manual com um modelo OpenRouter. Testar também com chave inválida.
- **Resultado esperado:** Chave nunca é exibida na íntegra nem registada em logs; conectividade válida responde com `providerId` e modelo servido exatos; chave inválida apresenta erro claro (401/auth).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B4. NVIDIA NIM
- **Procedimento:** Configurar chave API (e opcionalmente endpoint personalizado LAN/local como `http://localhost:8000/v1` ou padrão `https://integrate.api.nvidia.com/v1`), testar conectividade e enviar um pedido em streaming.
- **Resultado esperado:** Endpoint guardado sem perda após reinício; streaming funcional; erros de rede/autenticação comunicados de forma acionável.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B5. Google Gemini
- **Procedimento:** Configurar chave API Gemini em **Settings → API Keys & Secrets**, testar conectividade em **AI Control** e enviar um pedido no chat (verificando o seletor rápido no HUD e o rodapé de encaminhamento).
- **Resultado esperado:** Resposta correta do Gemini com identificação explícita do fornecedor e modelo servido; filtro do seletor rápido do HUD (`All`, `Ollama`, `OpenRouter`, `NVIDIA NIM`, `Gemini`) funcional.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### B6. Pesquisa web
- **Procedimento:** Ativar autorização de integrações externas e pesquisa automática; testar em português e inglês: (1) pedido atual (ex.: `"amanhã vai chover em Braga?"` ou notícias recentes); (2) pedido com erro/fornecedor não configurado; (3) pergunta de telemetria local (`"Qual é o estado atual de CPU, RAM e GPU?"` / `"Summarize current CPU, RAM, and GPU status."`).
- **Resultado esperado:** Pedidos atuais acionam pesquisa web real e devolvem fontes clicáveis, erros/fallback estruturados; perguntas de telemetria local não disparam pesquisa externa e devolvem métricas reais (incluindo GPU via `nvidia-smi` quando disponível).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## C. Funcionalidades

### C1. Conversas
- **Procedimento:** Criar, continuar e alternar entre mensagens/conversas, reiniciar o Jarvis e verificar o histórico e os rodapés de encaminhamento (`providerId`, modelo servido).
- **Resultado esperado:** Histórico preservado após reinício, sem mensagens duplicadas ou sobrescritas por respostas atrasadas/canceladas.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C2. Memória
- **Procedimento:** Guardar factos/entidades na conversa ou ecrã de Memória, pesquisar termos (incluindo acentos PT-PT), reiniciar o Jarvis e confirmar recuperação e ausência de corrupção SQLite.
- **Resultado esperado:** Memória persistente (`SQLite + FTS5`) guarda, pesquisa e recupera registos após reinício sem erros.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C3. Configurações
- **Procedimento:** Alterar idioma, preferências de navegador (`contextSharingDefault`, `maxContextChars`, `autoRefreshLocal`), pesquisa e política de IA; reiniciar o Jarvis.
- **Resultado esperado:** Todas as alterações persistem em `jarvis.config.json` após reinício e refletem imediatamente na interface.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C4. Navegador integrado
- **Procedimento:** Abrir o navegador integrado (`WebContentsView`), abrir/fechar separadores, navegar para um site HTTPS público, testar retroceder/avançar/recarregar e tentar navegar para esquema não permitido (ex.: `javascript:` ou `file://`).
- **Resultado esperado:** Navegação fluida e isolada no Electron; esquemas/permissões não autorizados são bloqueados com mensagem de erro clara.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C5. Contexto do navegador (Fase 5)
- **Procedimento:** No navegador integrado, testar **"Share Active Page with Jarvis"** e no chat **"Usar página aberta"** com os âmbitos **`metadata`**, **`selection`** (com e sem texto selecionado) e **`page`**, e modos **`one_shot`** e **`linked`**. Mudar de separador/URL para testar deteção de conteúdo desatualizado (*stale*) e testar `autoRefreshLocal` (local vs. cloud).
- **Resultado esperado:** Não extrai texto antes de confirmar; `selection` sem texto não faz fallback para página inteira; `metadata` não executa JS; estado *stale* é sinalizado; `autoRefreshLocal` nunca atualiza automaticamente para destinos cloud; o histórico guarda apenas metadados (não o texto completo da página).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C6. Consentimento cloud
- **Procedimento:** Anexar uma página no navegador (preferencialmente contendo texto simulado de email/token de teste) e enviar para um modelo cloud (OpenRouter/NVIDIA/Gemini) com consentimento ativo. Testar tanto **Autorizar** como **Cancelar**.
- **Resultado esperado:** Pedido cloud é pausado até confirmação explícita do utilizador; ao cancelar, nenhum conteúdo é enviado; dados sensíveis são redatados e a mensagem apresenta o `processingMode` e sinalizadores aplicáveis.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C7. Impressoras 3D (LAN)
- **Procedimento:** Autorizar descoberta LAN em **Settings** (se possuir impressora Klipper/Moonraker, OctoPrint ou Creality Stock LAN), testar ligação e tentativa de ação de escrita. Sem impressora física, validar estado offline/erro limpo.
- **Resultado esperado:** Sem descoberta antes de consentimento explícito; estado de ligação realista; comandos de escrita exigem confirmação explícita; ausência de impressora não gera exceções nem bloqueia a app.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C8. 3D Print Studio
- **Procedimento:** Abrir o ecrã **3D Print Studio**, verificar a mesa de impressão, perfis, catálogo e estado de deteção de slicers externos no Windows.
- **Resultado esperado:** Ecrã carrega sem erros de consola/UI, apresenta estado real de slicers instalados (ou mensagem clara caso não existam) e preserva alterações de projeto.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C9. Áudio
- **Procedimento:** Testar controlo de volume/sessões no mixer de áudio nativo Windows (Core Audio via `audio-mixer.cjs`) e síntese/reprodução de voz se configurada.
- **Resultado esperado:** Controlos refletem sessões de áudio reais do Windows sem travar o processo principal nem deixar processos PowerShell órfãos ao fechar o Jarvis.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### C10. Notificações e tabuleiro do sistema (System Tray)
- **Procedimento:** Minimizar/fechar a janela para o *system tray*, disparar uma notificação toast nativa do Windows, restaurar pelo tray e sair pela opção **Quit** do menu.
- **Resultado esperado:** Ícone aparece no tray, menu abre corretamente, notificação é entregue pelo Windows e **Quit** encerra todos os processos filhos (backend e Ollama gerido, se existir).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## D. Atualizações e dados

### D1. Atualização NSIS
- **Procedimento:** Em instalação NSIS, abrir **Settings → Updates** e clicar em **Check for Updates**. Quando existir release mais recente compatível com `latest.yml` e `SHA256SUMS.txt`, testar verificação, cancelamento de download e diálogo de confirmação antes de `quitAndInstall`.
- **Resultado esperado:** Valida apenas URLs HTTPS do repositório oficial, bloqueia downgrades, verifica hash SHA-256/SHA-512 e só instala após confirmação explícita do utilizador. Em caso de ausência de release mais recente, apresenta `up-to-date` ou erro claro sem bloquear a app.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D2. Atualização Portable
- **Procedimento:** No modo Portable, abrir **Settings → Updates** e verificar o comportamento apresentado quando há ou não nova versão.
- **Resultado esperado:** Indica claramente que builds Portable não fazem atualização automática in-place e disponibiliza ligação segura para a página oficial de GitHub Releases.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D3. Preservação de dados
- **Procedimento:** Criar conversas, memórias e alterar definições. Reinstalar/atualizar por cima (NSIS) ou substituir o `.exe` mantendo `Jarvis-Data\` (Portable).
- **Resultado esperado:** Todas as conversas, memórias SQLite, configurações e histórico permanecem intactos após a atualização.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D4. DPAPI (`secrets.vault.json`)
- **Procedimento:** Guardar uma chave API de teste, fechar e reabrir o Jarvis no mesmo utilizador Windows. Se possível, copiar a pasta `Jarvis-Data\` para outra conta Windows ou outro PC e verificar o comportamento esperado.
- **Resultado esperado:** Na mesma conta/máquina Windows as chaves desencriptam automaticamente via DPAPI (`dpapi-current-user`). Noutra conta/máquina Windows a chave não é exposta e o utilizador é avisado para reintroduzir as chaves API.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D5. Backups
- **Procedimento:** Acionar um backup local da base de dados de memória / exportação sanitizada de configuração e inspecionar os ficheiros gerados.
- **Resultado esperado:** Backup SQLite gerado com integridade válida e exportação JSON não contém chaves API nem segredos em texto limpo.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### D6. Desinstalação
- **Procedimento:** Desinstalar o Jarvis (NSIS) através de *Definições do Windows → Aplicações Instaladas*. Confirmar estado dos ficheiros em `%APPDATA%\Jarvis\data\`.
- **Resultado esperado:** Aplicação e atalhos são removidos sem erro; dados pessoais em `%APPDATA%\Jarvis\data\` são preservados (`deleteAppDataOnUninstall: false`).
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## E. Distribuição

### E1. Workflow GitHub Actions (`build-windows.yml`)
- **Procedimento:** Quando o maintainer decidir publicar, disparar `workflow_dispatch` ou push de tag `v1.4.0` no GitHub Actions (`windows-latest`).
- **Resultado esperado:** Todas as etapas (`npm ci`, `verify-native-deps`, `lint`, `build`, `test:all`, `build-electron.mjs`, `test-windows-release.ps1`, `prepare-release-notes.mjs`) concluem com sucesso.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### E2. Instaladores publicados
- **Procedimento:** Confirmar na página da release a existência e tamanho não nulo de `Jarvis-Setup-1.4.0-x64.exe`, `Jarvis-Portable-1.4.0-x64.exe` e ficheiro(s) `*.blockmap`.
- **Resultado esperado:** Todos os artefactos presentes, descarregáveis e não corrompidos.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### E3. Checksums (`SHA256SUMS.txt`)
- **Procedimento:** Em PowerShell, executar `Get-FileHash .\Jarvis-Setup-1.4.0-x64.exe -Algorithm SHA256` e `Get-FileHash .\Jarvis-Portable-1.4.0-x64.exe -Algorithm SHA256` e comparar com `SHA256SUMS.txt`.
- **Resultado esperado:** Correspondência exata de todos os hashes SHA-256.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### E4. Metadados (`latest.yml` e `release-env.json`)
- **Procedimento:** Inspecionar `latest.yml` e `release-env.json` anexados à release.
- **Resultado esperado:** Versão `1.4.0`, tag `v1.4.0`, canal `stable`, `isPrerelease: false`, `makeLatest: true`, `platform: win32`, `arch: x64`, `buildId` coerente e hash `sha512` presente em `latest.yml`.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### E5. Notas de lançamento (`release-notes.md`)
- **Procedimento:** Rever o texto publicado na página da GitHub Release `v1.4.0`.
- **Resultado esperado:** Inclui aviso claro de build unsigned (SmartScreen), comparação NSIS vs. Portable, secção de requisitos/limitações, conteúdo do `CHANGELOG.md` e zero segredos ou caminhos privados.
- **Resultado observado:** `________________________________________`
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

---

## F. Verificação Automatizada Opcional em Windows PowerShell

Após clonar o repositório em Windows (apenas para programadores/QA):

- [ ] `npm.cmd run lint`
- [ ] `npm.cmd run build`
- [ ] `npm.cmd run test:ai`
- [ ] `npm.cmd run test:security`
- [ ] `npm.cmd run test:all`
- [ ] `pwsh -ExecutionPolicy Bypass -File scripts/test-windows-release.ps1` *(após gerar os `.exe`)*

---

## G. Gravação e Captura de Ecrã Nativa (v1.4.0 Fase 2)

> **Estado:** **Não testado em Windows real** *(executar em Windows 10/11 x64 antes da release final 1.4.0)*.

### G1. Seleção de fontes e privacidade
- **Procedimento:** Abrir o separador **Capture**. Confirmar que nenhuma miniatura nem captura é feita antes de clicar em **Load Sources**. Clicar em **Load Sources** e alternar os filtros **All**, **Screens** e **Windows**.
- **Resultado esperado:** Lista correta de monitores (com resolução real e indicação de monitor principal em setups multi-monitor) e janelas abertas. Sem captura silenciosa ao iniciar.
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G2. Gravação, pausa, retoma, áudio e indicador
- **Procedimento:** Selecionar um ecrã, testar **Preview Source**, iniciar **Start Recording** com microfone e áudio do sistema ativados, aguardar 5s, clicar **Pause**, aguardar 5s, clicar **Resume**, aguardar 5s e clicar **Stop & Save**. Repetir numa janela individual e sem microfone ligado.
- **Resultado esperado:** Indicador **REC** visível no topo e na sidebar (mesmo ao mudar de separador) e no Tray do Windows; duração final exclui o tempo em pausa (~10s); áudio de sistema funciona em ecrã completo (limitação por janela documentada); ausência de microfone permite gravação apenas com vídeo sem crash.
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G3. Captura PNG, biblioteca, exportação e eliminação confirmada
- **Procedimento:** Capturar um screenshot (**Capture PNG**), pré-visualizar vídeo e PNG na biblioteca, renomear um item (tentar caracteres inválidos e nomes como `CON`), exportar via **Export** para pasta escolhida (testar cancelar e confirmar), testar **Show in Folder** e eliminar apenas após confirmação explícita (**Confirm Delete**).
- **Resultado esperado:** Ficheiros abrem no Windows Media Player / VLC / Fotos; exportar preserva o original no Jarvis; eliminação exige 2.º passo de confirmação; nenhum ficheiro é apagado automaticamente.
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G4. Encerramento seguro durante gravação (Janela e Tray)
- **Procedimento:** Iniciar uma gravação de 5 segundos e tentar: (1) fechar a janela principal do Jarvis; e (2) escolher **Quit Jarvis** no ícone da Tray do Windows. Testar **Keep Recording** e **Stop & Save Recording**.
- **Resultado esperado:** Aviso nativo único pergunta entre *Stop & Save Recording* e *Keep Recording* tanto ao fechar a janela como ao sair pela Tray; se cancelar, a gravação continua; se confirmar fechar, o renderer pára o `MediaRecorder`, faz *flush* do último chunk e finaliza a gravação sem perder o trecho final.
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

### G5. Recuperação de `.part`, índice corrompido e limitação WebM
- **Procedimento:** Verificar que um ficheiro `.part` órfão válido aparece no painel *Pending Recovery Files* (nunca apagado automaticamente), testar **Recover / Finalize** e verificar a nota sobre duração/seek (`EBML Cues`) dos WebM nativos no leitor do Windows. Testar também exportar `.webm` (sem aceitar extensão `.png`).
- **Resultado esperado:** Nenhum ficheiro é apagado automaticamente; WebM nativo reproduz corretamente (duração/*seek* podem variar entre leitores sem FFmpeg); exportação bloqueia extensões incompatíveis.
- **Estado:** `Não testado` | `[ ] Aprovado` `[ ] Falhado` `[x] Não testado`

