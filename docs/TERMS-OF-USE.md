# Terms-of-Use Guidance for `openclaw-sub`

`openclaw-sub` (`clawsub`) routes AI work across subscription CLIs you already own and pay for.
Using it responsibly means understanding what it is — and what it is not.

---

## What `clawsub` does

`clawsub` reads the exact quota-reset timestamp a CLI outputs (`usage_limit_reached: resets 6:50pm`),
waits until that moment, and then routes the next turn to the next available CLI in your chain.
It never retries rejected requests, never obscures the source of a request, and never attempts
to exceed a provider's stated rate limit.

## Your responsibilities

### Use only your own subscriptions

Each CLI in your chain (`claude`, `codex`, `agy`, `gemini`, `ollama`) must be authenticated
under **your own** account:

- Do not use a friend's, employer's, or any other person's subscription credentials.
- Do not share your OAuth session or token with other users or machines beyond your own.
- Do not pool subscriptions across multiple accounts to increase aggregate throughput.

This applies even when the accounts are within the same organization: check your plan terms.

### Respect each provider's terms of service

`clawsub` is a local routing tool. It does not modify, intercept, or proxy provider API calls;
it simply invokes the official CLI binary you installed. You remain subject to each provider's
terms of service when you use their CLI:

| CLI | Provider | Terms |
| :--- | :--- | :--- |
| `claude` | Anthropic | [anthropic.com/legal/aup](https://www.anthropic.com/legal/aup) |
| `codex` | OpenAI | [openai.com/policies/usage-policies](https://openai.com/policies/usage-policies) |
| `agy` / `gemini` | Google | [ai.google.dev/terms](https://ai.google.dev/terms) |
| `ollama` | (self-hosted) | Governed by the model's own license |

### Automation and 24/7 usage

Most consumer subscription plans permit personal automation and agent use, but verify your plan:

- Some plans (e.g., Claude Pro vs. Max) have different automation allowances.
- Running a 24/7 personal assistant bot for your own use is generally permitted.
- Reselling AI outputs, running commercial services, or serving third parties may require a
  higher-tier or API plan — check with the provider.

### Quiet windows and reservation windows are your friend

`clawsub`'s `quietWindows` and `quotaReservationWindows` are designed to help you stay within
your subscription's intended usage pattern — not to maximize consumption. Configure them to
match when you actually need AI access, and let the subscription rest the rest of the time.

---

## Summary

> Use `clawsub` with your own subscriptions, for your own work, within each provider's terms.
> `clawsub` waits for quota resets; it does not circumvent them.

If you are unsure whether a specific use case is permitted, contact the relevant provider
directly before proceeding.
