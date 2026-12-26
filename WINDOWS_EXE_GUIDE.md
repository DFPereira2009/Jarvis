# Jarvis — Guia de Instalação e Utilização no Windows

**Versão de referência:** `1.3.0` · **Plataforma:** Windows 10 / 11 (64-bit `x64`)

Este é o guia principal para **utilizadores finais** do Jarvis no Windows. Não precisa de instalar **Node.js, Git, Python, Docker ou base de dados externa** nem de usar comandos de terminal para instalar e utilizar a aplicação.

> Para compilar a partir do código-fonte, desenvolver ou publicar releases, consulte [`docs/windows-desktop.md`](./docs/windows-desktop.md). Para uma visão geral do projeto, consulte [`README.md`](./README.md).

---

## Índice

- [A. Instalação normal (NSIS)](#a-instalação-normal-nsis)
- [B. Versão Portable](#b-versão-portable)
- [Primeiro arranque e configuração](#primeiro-arranque-e-configuração)
- [Atualizações e verificação de integridade](#atualizações-e-verificação-de-integridade)
- [Dados, privacidade e preservação](#dados-privacidade-e-preservação)
- [Resolução de problemas (Troubleshooting)](#resolução-de-problemas-troubleshooting)

---

## A. Instalação normal (NSIS)

Recomendada para a maioria dos utilizadores de Windows 10 e Windows 11.

### 1. Onde obter o instalador

Descarregue sempre os ficheiros oficiais na página de Releases do repositório:

- **Página de Releases:** <https://github.com/DFPereira2009/Jarvis/releases>
- **Instalador (v1.3.0):** `Jarvis-Setup-1.3.0-x64.exe`
- **Checksums de verificação:** `SHA256SUMS.txt`

*(Recomendado)* Antes de executar o instalador, confirme a integridade do ficheiro com PowerShell:

```powershell
Get-FileHash .\Jarvis-Setup-1.3.0-x64.exe -Algorithm SHA256
```

Compare o valor devolvido com a linha correspondente em `SHA256SUMS.txt` publicada na mesma release.

### 2. Executar o instalador e concluir a instalação

1. Faça duplo clique em `Jarvis-Setup-1.3.0-x64.exe`.
2. **Aviso do Windows Defender SmartScreen:** Se a release for comunitária sem assinatura digital Authenticode, o Windows poderá mostrar *"O Windows protegeu o seu PC"* (*"Windows protected your PC"*). Se tiver verificado o hash SHA-256 a partir da release oficial, clique em **Mais informações → Executar mesmo assim** (*More info → Run anyway*).
3. A instalação é configurada **por utilizador** por omissão (`perMachine: false`, `requestedExecutionLevel: asInvoker`), sem exigir elevação de administrador.
4. Escolha a pasta de destino se desejar (o assistente permite alterar a diretoria de instalação).
5. Conclua o assistente. São criados atalhos no **Menu Iniciar** e no **Ambiente de Trabalho** (*Desktop*) com o nome **Jarvis**.

### 3. Onde encontrar, iniciar e fechar o Jarvis

- **Iniciar:** Utilize o atalho **Jarvis** no Menu Iniciar ou no Ambiente de Trabalho.
- **Fechar:** Pode fechar a janela principal ou utilizar o ícone **Jarvis** no tabuleiro do sistema (*system tray*) → **Quit Jarvis**. Ao fechar a aplicação, o processo de backend local é encerrado automaticamente.
- **Instância única:** O Jarvis evita abrir múltiplas instâncias simultâneas; voltar a iniciá-lo traz a janela existente para a frente.

### 4. Atualizar para versões posteriores

- Pode verificar, descarregar e autorizar a instalação de novas versões em **Settings → Updates** (ou pelo indicador de atualização na barra superior). Consulte os detalhes em [Atualizações e verificação de integridade](#atualizações-e-verificação-de-integridade).
- Também pode atualizar manualmente descarregando e executando o novo `Jarvis-Setup-<nova-versão>-x64.exe` sobre a instalação existente.

### 5. Desinstalar e preservação dos dados

1. Abra **Definições do Windows → Aplicações → Aplicações instaladas → Jarvis → Desinstalar** (ou execute `Uninstall Jarvis.exe` na pasta onde instalou o Jarvis).
2. O desinstalador remove os ficheiros da aplicação e os atalhos.
3. **Preservação de dados:** Por conceção (`deleteAppDataOnUninstall: false`), a pasta **`%APPDATA%\Jarvis\`** (onde residem configurações, segredos encriptados, memória SQLite e backups) **não é apagada** durante a desinstalação. Só elimine essa pasta manualmente se quiser apagar todos os seus dados pessoais de forma permanente.

---

## B. Versão Portable

Indicada para utilizar o Jarvis a partir de uma pasta dedicada ou unidade USB sem instalação tradicional.

### 1. Onde obter e como iniciar

1. Descarregue `Jarvis-Portable-1.3.0-x64.exe` na [página de Releases](https://github.com/DFPereira2009/Jarvis/releases) (e opcionalmente `SHA256SUMS.txt` para confirmar a integridade com `Get-FileHash`).
2. Coloque o executável numa pasta com **permissões de escrita** (por exemplo, `D:\Apps\Jarvis\` ou uma pen USB). Evite pastas protegidas pelo Windows como `C:\Program Files\`.
3. Faça duplo clique em `Jarvis-Portable-1.3.0-x64.exe`.

### 2. Localização dos dados e comportamento de fallback

- O executável Portable deteta `PORTABLE_EXECUTABLE_DIR` e cria a pasta **`Jarvis-Data\`** diretamente ao lado de `Jarvis-Portable-1.3.0-x64.exe`, guardando aí dados, configurações, memória SQLite, logs, backups e `window-state.json`.
- **Fallback automático se a pasta for só-leitura:** Se o executável estiver numa localização sem permissão de escrita (por exemplo, unidade bloqueada ou pasta protegida do sistema), o Jarvis recorre automaticamente a **`%APPDATA%\Jarvis\data\`** e **`%APPDATA%\Jarvis\window-state.json`** para não falhar ao arrancar.

### 3. Transportar entre computadores e limitações importantes

> [!IMPORTANT]
> **A versão Portable não é 100% autónoma em todos os cenários:**
> - **Ollama e modelos locais não vêm incluídos:** Para usar IA local num outro computador, esse PC precisa de ter o Ollama instalado e os modelos descarregados (ou deve usar fornecedores cloud).
> - **Segredos encriptados (`secrets.vault.json`):** No Windows, o cofre de segredos v2 protege a chave de encriptação com **Windows DPAPI (`dpapi-current-user`)**, vinculada à conta de utilizador e máquina Windows onde as chaves foram guardadas. *(O formato legado v1 também deriva a chave de informações locais da máquina e utilizador.)* Ao copiar `Jarvis-Data\` para outro PC ou outra conta Windows, as configurações e a memória SQLite acompanham a pasta, **mas poderá ter de voltar a introduzir as suas chaves API**.
> - **Fallback de escrita:** Confirme sempre que a pasta de destino permite escrita; caso contrário, novos dados irão para `%APPDATA%\Jarvis\data\` nesse computador.

### 4. Comparação: NSIS vs. Portable

| Característica | Instalação Normal (NSIS) | Versão Portable |
| --- | --- | --- |
| Requer instalação | Sim (assistente por utilizador) | Não |
| Atalhos no Menu Iniciar / Desktop | Sim | Não |
| Localização dos dados | `%APPDATA%\Jarvis\data\` | `<PastaDoExecutável>\Jarvis-Data\` *(se gravável)* |
| Atualização dentro da app (`Settings → Updates`) | Suportada (`electron-updater` + confirmação) | Manual (abre a página de Releases) |
| Desinstalação | Windows *Aplicações instaladas* / `Uninstall Jarvis.exe` | Apagar o executável e (opcionalmente) `Jarvis-Data\` |

---

## Primeiro arranque e configuração

Ao abrir o Jarvis pela primeira vez, surge o assistente de configuração inicial (**Onboarding Wizard**) composto por 3 passos:

1. **`1. Detected System`:** Inspeção **apenas de leitura** do sistema operativo, CPU, memória RAM, GPU/aceleração, espaço em disco, motor de voz e deteção opcional do **Ollama**.
2. **`2. Language & AI`:** Escolha do idioma (inclui `pt-PT`, `en-GB`, `en-US`, `es-ES`, `fr-FR`) e política inicial de IA/privacidade.
3. **`3. Permissions`:** Definição explícita de permissões iniciais (por exemplo, integrações externas e rede local, mantendo tudo seguro por omissão).

### Fornecedores de IA e chaves API

- Pode configurar chaves API opcionais a qualquer momento em **Settings → API Keys & Secrets**:
  - **Google Gemini** (`geminiApiKey`)
  - **OpenRouter** (`openrouterApiKey`)
  - **NVIDIA NIM** (`nvidiaApiKey`)
  - **Pesquisa Web opcional:** **LangSearch** (`langsearchApiKey`), **Tavily** (`tavilyApiKey`) e **Brave Search** (`braveApiKey`)
- As chaves são guardadas encriptadas localmente em `secrets.vault.json` (AES-256-GCM). **Nunca partilhe este ficheiro** nem cole chaves reais em issues, logs ou capturas de ecrã.

### Modelos locais e integração com Ollama

- **O Ollama é opcional:** Pode abrir e utilizar o Jarvis normalmente sem Ollama instalado (usando o espaço de trabalho, memória local e/ou fornecedores cloud). O Ollama é necessário **apenas** se pretender executar modelos de IA localmente através dele.
- O Jarvis **não** descarrega modelos grandes automaticamente sem a sua autorização.
- Quando o Ollama está instalado no Windows (caminhos padrão como `%LOCALAPPDATA%\Programs\Ollama\ollama.exe`), o Jarvis consegue detetar o estado (`not_installed`, `installed_stopped`, em execução ou `stopped_unexpectedly`) e respeita a variável de ambiente `OLLAMA_MODELS`.
- **Como verificar se um modelo local está disponível:**
  - Dentro do Jarvis, abra **Settings → System & Region** (campos *Ollama Runtime* e *Active Local Model*) ou utilize o seletor de modelo no HUD.
  - Opcionalmente, num terminal Windows, pode executar `ollama list` para ver os modelos instalados localmente.
- **Quando o Ollama não está instalado ou não está em execução:** O Jarvis continua a abrir e a responder normalmente através de fornecedores cloud configurados; os modelos locais apenas ficam indisponíveis (sem fallback silencioso de um modelo local para um modelo cloud).

---

## Atualizações e verificação de integridade

### Como verificar atualizações

Abra **Settings → Updates** (ou clique no indicador de atualização na barra superior). O Jarvis consulta as releases oficiais de `DFPereira2009/Jarvis` no GitHub, compara a versão SemVer e o `buildId` e apresenta o estado real (`up-to-date`, `available`, `portable-update-available`, `incompatible` ou `error`).

### Como funciona na instalação NSIS

1. Se existir uma versão compatível mais recente, pode rever as notas de lançamento e iniciar o descarregamento.
2. Durante o descarregamento, o progresso é apresentado e pode **cancelar** antes de instalar.
3. Antes de permitir a instalação, o Jarvis valida a **integridade** do ficheiro descarregado (verificação **SHA-256** via `SHA256SUMS.txt` e/ou **SHA-512** via `latest.yml`, descartando automaticamente qualquer ficheiro que falhe a verificação).
4. Só após a sua **confirmação explícita** o Jarvis executa `quitAndInstall` para fechar a aplicação, atualizar os binários e reiniciar. Os seus dados em `%APPDATA%\Jarvis\data\` são preservados.

> [!NOTE]
> O fluxo completo de atualização automática *in-place* (NSIS) está implementado e testado em testes automatizados, mas a validação fim-a-fim entre duas releases Windows reais empacotadas depende da publicação oficial no GitHub.

### Como funciona na versão Portable

A versão Portable deteta o modo `portable` e **não** sobrescreve o executável em execução. Quando existe uma versão mais recente, apresenta o estado `portable-update-available` e fornece ligação direta para a página de Releases do GitHub para descarregamento manual, mantendo a sua pasta `Jarvis-Data\`.

### Diferença entre SHA-256 e assinatura digital Authenticode

| Mecanismo | O que verifica | Situação |
| --- | --- | --- |
| **Checksum SHA-256** (`SHA256SUMS.txt`) | **Integridade do ficheiro:** confirma que o `.exe` não foi alterado nem corrompido durante o descarregamento. | Publicado e validado automaticamente em todas as releases. |
| **Assinatura digital Authenticode** | **Identidade do editor:** confirma criptograficamente quem assinou o executável e evita avisos do SmartScreen. | Só está presente quando a release é compilada com certificado de assinatura (`WIN_CSC_LINK`); caso contrário, as notas de lançamento indicam honestamente *Unsigned Community Open-Source Build*. |

---

## Dados, privacidade e preservação

### Onde ficam guardados os dados

- **Instalação normal (NSIS):** `%APPDATA%\Jarvis\data\` *(por compatibilidade, se essa pasta não existir e existir a pasta legada `%APPDATA%\OpenJarvis\data\`, o Jarvis reutiliza-a)*. O estado da janela fica em `%APPDATA%\Jarvis\window-state.json`.
- **Versão Portable:** `<PastaDoExecutável>\Jarvis-Data\` *(incluindo `window-state.json`)*. Se a pasta for só-leitura, faz fallback para `%APPDATA%\Jarvis\data\`.
- **Modo desenvolvimento:** `./data` na pasta do repositório.

Dentro da pasta de dados principal existem as seguintes subpastas e ficheiros (criados automaticamente):

| Caminho relativo | Conteúdo |
| --- | --- |
| `config\jarvis.config.json` | Configurações gerais da aplicação (recuperado automaticamente se corrompido, com backup). |
| `config\secrets.vault.json` | Cofre encriptado (AES-256-GCM) com chaves API e segredos configurados. |
| `database\jarvis-memory.sqlite` | Base de dados SQLite + FTS5 com conversas, memória e grafo de conhecimento *(ou `jarvis-memory.sqlite` na raiz se existir uma instalação legada)*. |
| `memory\` | Dados auxiliares de memória. |
| `backups\` | Backups locais criados pelo utilizador ou pelo sistema. |
| `logs\` | Registos locais úteis para diagnóstico. |
| `devices\` | Perfis e configurações de dispositivos (ex.: impressoras 3D na rede local). |
| `cache\` e `models\` | Cache e pastas reservadas para recursos locais. |

### Preservação em atualizações e desinstalação

- **Atualizações (NSIS):** Substituem apenas os ficheiros da aplicação, preservando integralmente `%APPDATA%\Jarvis\data\`.
- **Desinstalação (NSIS):** Remove binários e atalhos, preservando `%APPDATA%\Jarvis\`.
- **Portable:** Ao substituir o executável por uma versão mais recente, mantenha a pasta `Jarvis-Data\` ao lado dele.

### Backups e exportação de configuração

Em **Settings → Storage & Backup**:

- **Create Local Backup** (`POST /api/backup`): Cria uma cópia de segurança local na pasta `backups\`.
- **Export Sanitized Config JSON** (`GET /api/config/export`): Exporta um ficheiro `jarvis-config-*.json` com as suas configurações **sem segredos nem chaves API**.
- **Import Sanitized Configuration JSON** (`POST /api/config/import`): Permite importar um perfil exportado anteriormente.

### Recomendações para proteger os seus dados

- Faça backups regulares antes de grandes atualizações ou alterações manuais de configuração.
- Nunca partilhe `secrets.vault.json` nem a pasta `logs\` sem rever se existem dados pessoais ou URLs privados.
- Para eliminar completamente a aplicação e os seus dados no modo NSIS, desinstale primeiro pelo Windows e só depois apague `%APPDATA%\Jarvis\` se tiver a certeza de que não precisa das conversas nem da memória.

---

## Resolução de problemas (Troubleshooting)

Se um problema não tiver solução imediata abaixo, recolha informações de diagnóstico seguras (sem incluir chaves API): abra a pasta de dados pelo botão **Open Data Folder** (no ecrã de erro) ou aceda a **`logs\`**, **`Settings → Audit Log`** e **`Settings → Updates`** (versão e `buildId` do frontend e backend).

### 1. O Jarvis não inicia
- Confirme que não existe outra instância aberta no tabuleiro do sistema (*system tray*) ou no Gestor de Tarefas do Windows.
- Confirme que o sistema é **Windows 10/11 64-bit (`x64`)**.
- Se o ecrã de erro (`Startup Issue`) aparecer, clique em **Retry Startup** ou em **Open Data Folder** para inspecionar os ficheiros em `logs\`.

### 2. A aplicação apresenta ecrã vazio
- Aguarde alguns segundos no primeiro arranque (o backend local prepara o SQLite antes de servir a interface).
- Feche completamente o Jarvis (**Quit Jarvis** no tabuleiro do sistema) e abra-o novamente.
- Se persistir, recolha os ficheiros recentes em `logs\` e verifique se um antivírus colocou ficheiros da instalação em quarentena.

### 3. O backend não responde
- O backend local corre em `127.0.0.1` gerido pelo processo principal do Electron. Use **Retry Startup** no ecrã de erro ou reinicie a aplicação.
- Verifique se o antivírus ou firewall local bloqueou a comunicação em `localhost` / `127.0.0.1`.
- Se o problema persistir, anote a mensagem exibida no ecrã de erro e os logs em `logs\` (sem partilhar segredos).

### 4. O Ollama não está disponível
- Lembre-se de que o **Ollama é opcional**: só é necessário para modelos locais.
- Confirme em **Settings → System & Region** o estado do *Ollama Runtime*:
  - `not_installed`: instale o Ollama a partir de <https://ollama.com> se quiser usar modelos locais.
  - `installed_stopped` / `stopped_unexpectedly`: abra o Ollama ou verifique se o serviço local inicia sem erros.
- Em alternativa, configure um fornecedor cloud em **Settings → API Keys & Secrets**.

### 5. Modelo local não encontrado
- Confirme se o modelo está realmente instalado no Ollama (por exemplo, executando `ollama list` num terminal).
- Se guardar modelos numa pasta personalizada, confirme que a variável de ambiente `OLLAMA_MODELS` aponta para essa pasta.
- Reinicie o Jarvis após instalar um novo modelo no Ollama para atualizar a lista descoberta.

### 6. Erros de ligação a fornecedores cloud
- Confirme em **Settings → API Keys & Secrets** se a chave API do fornecedor escolhido (OpenRouter, NVIDIA NIM ou Google Gemini) está configurada e válida.
- Verifique a ligação à Internet, quota/saldo da conta no fornecedor e se um proxy/firewall bloqueia HTTPS de saída.
- Consulte **Settings → Audit Log** ou a mensagem apresentada no chat para identificar erros como `401/403` (autenticação), `429` (limite de pedidos) ou timeout.

### 7. Problemas durante atualizações
- **Na versão Portable:** atualizações *in-place* não são suportadas; descarregue manualmente a nova versão na página de Releases.
- **Erro de integridade (SHA-256 / SHA-512 mismatch):** o ficheiro descarregado foi descartado por segurança. Verifique a ligação e tente novamente a partir de `DFPereira2009/Jarvis`.
- **Estado `incompatible` ou `error`:** confirme que a release no GitHub inclui os instaladores Windows `x64`, `latest.yml` e `SHA256SUMS.txt`. Pode sempre atualizar manualmente executando o novo `Jarvis-Setup-<versão>-x64.exe` (os dados em `%APPDATA%\Jarvis\data\` são preservados).

### 8. Problemas com a versão Portable
- **A pasta `Jarvis-Data\` não apareceu ao lado do `.exe`:** verifique se a pasta tem permissão de escrita (não use `C:\Program Files\` nem a raiz protegida de `C:\`). Nesse caso, o Jarvis recorreu automaticamente a `%APPDATA%\Jarvis\data\`.
- **Chaves API pedidas novamente após mudar de PC:** comportamento esperado quando `secrets.vault.json` usa proteção Windows DPAPI (`dpapi-current-user`). Introduza as chaves novamente nesse computador.

### 9. Problemas de permissões, SmartScreen, Firewall ou antivírus
- **SmartScreen (*"Windows protected your PC"*):** normal em builds open-source sem assinatura Authenticode. Confirme primeiro o SHA-256 com `Get-FileHash` contra `SHA256SUMS.txt` e só depois escolha **Mais informações → Executar mesmo assim**.
- **Firewall do Windows:** o Jarvis escuta apenas em `127.0.0.1` por omissão. Só permita acesso em rede **Privada** se ativar funcionalidades opcionais de rede local (ex.: impressoras 3D na LAN).
- **Permissões / antivírus:** use a instalação por utilizador (sem precisar de executar como Administrador). Se o antivírus bloquear a instalação ou o backend, verifique a quarentena e confirme a integridade do `.exe` através do `SHA256SUMS.txt`.

---

## Documentação Relacionada

- [`README.md`](./README.md) — Visão geral e funcionalidades do Jarvis.
- [`docs/windows-desktop.md`](./docs/windows-desktop.md) — Guia para programadores, compilação `.exe`, smoke tests e publicação de releases no GitHub.
- [`docs/WINDOWS_VALIDATION_CHECKLIST.md`](./docs/WINDOWS_VALIDATION_CHECKLIST.md) — Checklist de validação manual no Windows.
- [`SECURITY.md`](./SECURITY.md) — Política de segurança.
