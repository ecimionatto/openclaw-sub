# Troubleshooting `openclaw-sub` (`clawsub`)

Quick fixes for the most common setup and runtime issues. For automated diagnosis run:

```bash
clawsub doctor --probe
```

---

## Headless / SSH OAuth Login

### Claude (`claude`)

```bash
# Interactive browser-based OAuth authorization:
claude setup-token
# The command opens a browser (or prints a URL to open manually).
# Complete authorization in the browser, then copy the token it displays.
export CLAUDE_CODE_OAUTH_TOKEN="your-oauth-token-here"
# Persist it in ~/.bashrc or your systemd unit's [Service] Environment= block.
```

### Codex (`codex`)

```bash
codex login --device-auth
# Prints a device code + verification URL. Open the URL on any browser, paste the code.
# No local browser required.
```

### Gemini / `agy`

```bash
NO_BROWSER=true gemini
# Or via the agy alias:
NO_BROWSER=true agy
# Prints an auth URL. Open it in any browser and paste back the code.
```

After auth completes, verify with `clawsub doctor --probe` — a green tick next to each provider means the token is valid and the CLI is reachable.

---

## Ubuntu `systemd --user` / D-Bus / `loginctl enable-linger`

When running `clawsub` as a non-root user service (e.g. inside a VPS cron or systemd user unit), the D-Bus session bus may not be available and `loginctl enable-linger` is required so the user slice survives after SSH logout.

```bash
# 1. Enable linger so the user slice (and your systemd --user units) stay alive:
sudo loginctl enable-linger $USER

# 2. Verify:
loginctl show-user $USER | grep Linger
# Expected: Linger=yes

# 3. If clawsub reports "Failed to connect to bus: No such file or directory":

# In a shell (e.g. ~/.bashrc) — shell substitution works here:
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus

# In a systemd unit [Service] block — Environment= does NOT evaluate shell
# substitution; use the %t specifier (expands to /run/user/<uid>) instead:
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=%t/bus

# 4. Reload and start your user unit:
systemctl --user daemon-reload
systemctl --user enable --now clawsub-loop.service
```

If you bootstrapped with `scripts/install-ubuntu.sh`, linger is enabled automatically. Run `clawsub doctor --probe` to confirm.

---

## Windows WSL2 Setup

`clawsub` runs inside a WSL2 Ubuntu shell. The Windows host browser is used for OAuth.

```bash
# 1. Install WSL2 Ubuntu (PowerShell, as Administrator):
wsl --install -d Ubuntu-24.04

# 2. Open the Ubuntu shell, then follow the standard Ubuntu bootstrapper:
CLAWSUB_CHAIN=claude bash <(curl -fsSL https://raw.githubusercontent.com/ecimionatto/openclaw-sub/main/scripts/install-ubuntu.sh)

# 3. For headless OAuth inside WSL2 (browser auto-opens on the Windows host):
claude setup-token     # or: codex login --device-auth
# WSL2 forwards the localhost callback to Windows automatically.
```

**Known issue — WSL1 vs WSL2:** `clawsub doctor` checks for `/proc/version` containing `WSL2`. If you are on WSL1, upgrade:

```powershell
wsl --set-version Ubuntu-24.04 2
```

---

## Ollama Host-RAM Limits

Ollama is `clawsub`'s optional offline fallback. Large models can exhaust host RAM.

**Symptoms:** `ollama run <model>` hangs or crashes; `clawsub doctor` shows `ollama: timeout`.

**Fixes:**

```bash
# 1. Check available RAM:
free -h

# 2. Use a quantized smaller model that fits in RAM:
#    7B at Q4 ≈ 4 GB, 13B at Q4 ≈ 8 GB, 70B at Q4 ≈ 40 GB
ollama pull llama3.2:3b-instruct-q4_K_M   # 2 GB — fits in 4 GB RAM machines

# 3. Set a RAM cap in /etc/systemd/system/ollama.service (system unit):
#    LimitRSS is not enforced on Linux — use MemoryMax= instead:
[Service]
Environment="OLLAMA_MAX_LOADED_MODELS=1"
MemoryMax=6G

# 4. Reload (system unit):
sudo systemctl daemon-reload && sudo systemctl restart ollama

# For a user unit (~/.config/systemd/user/ollama.service), no sudo needed:
systemctl --user daemon-reload && systemctl --user restart ollama
```

If Ollama is not installed at all, `clawsub` will skip it in the failover chain — no error. Set `CLAWSUB_CHAIN=claude,codex` to exclude it explicitly.

---

## Expired Auth / Retired Model Recovery

### Expired OAuth token

```bash
clawsub doctor --probe
# Output lists which providers have expired or missing tokens.

# Re-authenticate the failing provider:
claude setup-token          # Claude
codex login --device-auth   # Codex
NO_BROWSER=true gemini      # Gemini
NO_BROWSER=true agy         # agy alias
```

### Retired or sunset model

If a provider's model has been retired, the CLI returns a `model_not_found` or `404` error. `clawsub doctor --probe` surfaces this as a yellow warning.

**Fix:** Select a supported replacement model first, then optionally update the CLI.

```bash
# 1. Check which models the provider currently supports:
#    Claude — see https://docs.anthropic.com/en/docs/about-claude/models
#    Codex  — see https://platform.openai.com/docs/models
#    Gemini — see https://ai.google.dev/gemini-api/docs/models

# 2. Configure clawsub to use a supported model (example for Claude):
clawsub config set claude.model claude-sonnet-4-5

# 3. Optionally update the subscription CLI to its latest version:
npm update -g @anthropic-ai/claude-code   # Claude Code
npm update -g @openai/codex               # Codex
npm update -g @google/gemini-cli          # Gemini
```

Then re-run `clawsub doctor --probe` to confirm the replacement model is reachable.

### Stale baton after provider change

If the cross-model baton (`~/.openclaw/clawsub-baton.json`) references a provider that is now unavailable:

```bash
clawsub baton --clear   # wipe the stale baton and start a fresh session
```

---

## Still Stuck?

- Run `clawsub doctor --probe --json` and paste the output in a [GitHub issue](https://github.com/ecimionatto/openclaw-sub/issues).
- See the [Architecture docs](docs/ARCHITECTURE.md) for internals.
- See [CONTRIBUTING.md](CONTRIBUTING.md) if you want to fix or improve these docs.
