# Terms-of-Use Guidance for `openclaw-sub`

`openclaw-sub` (`clawsub`) routes AI work across subscription CLIs you already own and pay for.
Using it responsibly means understanding what it is — and what it is not.

---

## What `clawsub` does

`clawsub` reads the exact quota-reset timestamp a CLI outputs (`usage_limit_reached: resets 6:50pm`)
and immediately routes the current turn to the next available CLI in your chain — skipping the
limited provider until its reset timestamp is reached. It never retries rejected requests, never
obscures the source of a request, and never attempts to exceed a provider's stated rate limit.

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

| CLI | Provider | Subscription Terms |
| :--- | :--- | :--- |
| `claude` | Anthropic | [anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms) (Claude Pro / Max) |
| `codex` | OpenAI | [openai.com/policies/terms-of-use](https://openai.com/policies/terms-of-use) (ChatGPT Plus / Pro) |
| `agy` / `gemini` | Google | [policies.google.com/terms](https://policies.google.com/terms) + your Google One / AI Premium plan terms |
| `ollama` | (self-hosted) | Governed by the model's own license |

> These links point to the consumer subscription terms at time of writing. Verify the current
> URL for your specific plan directly on each provider's legal page before proceeding.

### Automation and 24/7 usage

Subscription plans vary by provider and tier. Before running automated or 24/7 workloads, check
your specific plan's current terms:

- Some plans (e.g., Claude Pro vs. Max) have different automation allowances — verify with the
  provider's current terms, not this document.
- Reselling AI outputs, running commercial services, or serving third parties may require a
  higher-tier or API plan — check with the provider.
- **Do not assume personal automation is permitted.** Each provider's terms change; confirm
  before you rely on them.

### Quiet windows and reservation windows are your friend

`clawsub`'s `quietWindows` and `quotaReservationWindows` are designed to help you stay within
your subscription's intended usage pattern — not to maximize consumption. Configure them to
match when you actually need AI access, and let the subscription rest the rest of the time.

---

## Summary

> Use `clawsub` with your own subscriptions, for your own work, within each provider's terms.
> `clawsub` skips a limited provider and routes elsewhere; it does not circumvent its cap.

If you are unsure whether a specific use case is permitted, contact the relevant provider
directly before proceeding.
