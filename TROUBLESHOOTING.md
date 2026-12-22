# Troubleshooting `openclaw-sub` (`clawsub`)

Quick fixes for the most common setup and runtime issues. For automated diagnosis run:

```bash
clawsub doctor --probe
```

---

## Headless / SSH OAuth Login

### Claude (`claude`)

```bash
# Non-interactive device-auth flow — works over SSH, in CI, inside tmux/screen:
claude setup-token
# Or: claude login --print-link (copy URL, open in browser on another machine)
```

If the browser never opens, set `BROWSER=` to suppress the auto-launch and copy the printed URL manually.

### Codex (`codex`)

```bash
codex login --device-auth
# Prints a device code + verification URL. Open the URL on any browser, paste the code.
# No local browser required.
```

### Gemini / `agy`

```bash
NO_BROWSER=true agy auth
# Or:
NO_BROWSER=true gemini auth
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
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus
# Add this line to ~/.bashrc or your systemd unit's [Service] Environment= block.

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

# 3. Set a RAM cap in /etc/systemd/system/ollama.service (or ~/.config/systemd/user/):
[Service]
Environment="OLLAMA_MAX_LOADED_MODELS=1"
LimitRSS=6G

# 4. Reload:
sudo systemctl daemon-reload && sudo systemctl restart ollama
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
NO_BROWSER=true agy auth    # Gemini / agy
```

### Retired or sunset model

If a provider's model has been retired, the CLI returns a `model_not_found` or `404` error. `clawsub doctor --probe` surfaces this as a yellow warning.

**Fix:** Update the subscription CLI to its latest version:

```bash
npm update -g @anthropic-ai/claude-code   # Claude Code
npm update -g @openai/codex               # Codex
npm update -g @google/gemini-cli          # Gemini
```

Then re-run `clawsub doctor --probe` to confirm the model is reachable.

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
