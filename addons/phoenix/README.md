# clawsub addon: phoenix

Opt-in observability for OpenClaw via [Arize Phoenix](https://phoenix.arize.com/).

Install: `clawsub addon install phoenix [--lan] [--port 6007] [--dry-run]`

This addon:
- Sets up an isolated Python venv with `arize-phoenix` and OTel exporters
- Installs systemd user services (`clawsub-phoenix.service` on `127.0.0.1:6006`)
- Optionally adds a LAN proxy dashboard on `:6007` with generated credentials
- Prints the `ufw allow` command when UFW is active

Dashboard: `clawsub dashboard [--log <file>] [--output <html>] [--serve <port>]`
