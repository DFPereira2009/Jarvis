# Windows Validation Checklist — AI Reliability & Provider Expansion

Run these manual checks on Windows 10/11 after building or starting the desktop app.

## 1. Ollama Daemon Detection
- [ ] **Ollama running:** Start `ollama serve` (or the Ollama desktop app), open **AI Control** (or click the model pill in the HUD), and click **Refresh**. Verify status shows **Running**, actual installed models appear, and active models loaded in VRAM reflect `/api/ps`.
- [ ] **Ollama stopped:** Quit Ollama, click **Refresh**. Verify status switches cleanly to **Offline** with an actionable error message and no fabricated or cached "online" badges.
- [ ] **Manual model lock persistence:** Set Selection Mode to **Manual**, select a specific Ollama model (e.g., `qwen3.5:9b`), refresh and restart the app. Verify the selected model stays locked and is never silently switched to another model.
- [ ] **Missing model handling:** With a missing model locked in Manual mode, send a prompt. Verify Jarvis reports `not_installed` / `model_not_found` clearly instead of silently falling back.

## 2. Qwen Thinking-Model Empty-Response Recovery
- [ ] Select a Qwen thinking model (e.g., `qwen3.5:4b` or `qwen3.5:9b`).
- [ ] Ask a short question (`"Reply with OK"`).
- [ ] Verify Jarvis completes without returning an empty bubble (retries once with `think: false` if thinking tokens exhaust content).

## 3. NVIDIA GPU & Host Hardware Telemetry
- [ ] Confirm `nvidia-smi` is accessible on Windows (`%WINDIR%\System32\nvidia-smi.exe` or `%ProgramFiles%\NVIDIA Corporation\NVSMI\nvidia-smi.exe`) if an NVIDIA GPU is installed.
- [ ] Open the HUD and confirm VRAM values show real measured GB (or `Shared` / `0` when unavailable — never hardcoded placeholders like `5.4 GB` or `12 GB`).
- [ ] Send a host telemetry prompt in Portuguese (`"Qual é o estado atual de CPU, RAM e GPU?"`) and English (`"Summarize current CPU, RAM, and GPU status."`).
- [ ] Verify neither prompt triggers external web research and both return real local CPU, RAM, and GPU metrics (even if Ollama is stopped).

## 4. False Cancellation & In-Flight Safety
- [ ] Send a prompt that takes several seconds to generate locally.
- [ ] Verify the response completes normally without spurious `"Client cancelled chat request"` errors.
- [ ] Click **Cancel** mid-request and confirm it cancels cleanly and re-enables the input.
- [ ] Verify starting a new message does not get overwritten by a late/aborted response.

## 5. HUD Quick Model & Provider Selector
- [ ] Click the model/provider selector in the main HUD to open the Quick Selector modal.
- [ ] Test switching between **Auto** and **Manual** policy modes.
- [ ] Test filtering by **All**, **Ollama**, **OpenRouter**, **NVIDIA NIM**, and **Gemini**, and searching by model name.
- [ ] Confirm message routing footers in the Conversation modal display the exact provider ID, actual model ID, and requested model ID (when different).

## 6. Cloud / LAN Provider Expansion
- [ ] Open **Settings > Secrets Vault** and save test API keys for **OpenRouter** and **NVIDIA NIM** (verify keys are never echoed back in full or logged).
- [ ] In **AI Control**, test each provider connectivity button (**Ollama**, **OpenRouter**, **NVIDIA NIM**, **Gemini**) and verify pass/fail status with clear 401/auth or network error messaging.
- [ ] Configure a custom **NVIDIA NIM** endpoint (hosted default `https://integrate.api.nvidia.com/v1` or local/LAN container `http://localhost:8000/v1`), save it, test connectivity, and send a streaming chat request.

## 7. Automated Test Suite (Windows PowerShell / CMD)
- [ ] `npm.cmd run test:ai`
- [ ] `npm.cmd run test:security`
- [ ] `npm.cmd run lint`
- [ ] `npm.cmd run build`
