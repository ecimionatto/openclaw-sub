---
layout: home
title: Home
nav_order: 1
---

## The Problem: Your Agent Loses Its Mind When a Subscription Hits Its Limit

You are running a 24/7 personal AI agent. It is halfway through a code review — three files
edited, two decisions made — when Claude Pro hits its 5-hour usage limit. Your agent fails over
to Codex. Codex knows nothing. The context is gone. The task starts over.

**`openclaw-sub` solves this with a Cross-Model Session Pass-Down Baton.** Before switching
CLIs, `clawsub` packages the conversation context — decisions made, files edited, what to do
next — into a structured handoff document. The incoming CLI picks it up and continues from where
the last one stopped. **Context survives the switch.**

## Quickstart (3 commands)

```bash
# 1. Log in to your existing subscription CLIs via browser OAuth — no API keys
claude login && codex login && agy

# 2. Wire clawsub as the failover router
npx github:ecimionatto/openclaw-sub init --chain claude,codex,agy --install-openclaw --install-skill --probe

# 3. Confirm everything is live
npx github:ecimionatto/openclaw-sub status
```

[Documentation](/openclaw-sub/docs/) · [Blog](/openclaw-sub/blog/) · [GitHub](https://github.com/ecimionatto/openclaw-sub)
