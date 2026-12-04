# Documentation Style Guide

## Audience-First Structure

Every doc follows: **Problem → Fix → Steps**.

1. Open with the problem the reader already has. One sentence.
2. State the fix in one sentence before any explanation.
3. Walk through steps in numbered order. Each step is one action.

Never bury the answer in background context.

## Language

- Plain English. Write for a developer who is not a native English speaker.
- Short sentences. If a sentence runs past 25 words, split it.
- Active voice: "Run the command." Not "The command should be run."
- Avoid hype words. See the [banned-phrase list](#banned-phrases).

## Commands

Every command a reader is expected to run must:

- Be a fenced code block with the shell language tag (` ```sh `).
- Run as-is without substitution unless placeholders are shown (`<your-token>`).
- Produce visible output so the reader knows it worked.

Do not embed commands inside prose sentences.

## Claims

Every factual claim must be backed by one of:

- A link to an authoritative source.
- A runnable command whose output proves the claim.
- A concrete number (latency in ms, file size in KB, version string).

"It is fast" is not a claim. "Cold-start is under 30 ms (see `node --test`)" is.

## AI-Authorship Disclosure

Docs written or substantially revised by an AI agent must include this line near the bottom:

```
> AI-authored: this document was generated or revised by an AI agent.
```

Place it before any license footer. Omit it only when the author can certify 100% human authorship.

## Screenshots

Screenshots must be scrubbed before commit:

- No API tokens, secrets, or bearer strings visible.
- No visible prompts.
- No email addresses or usernames.
- No IP addresses or hostnames.

Use a tool like `exiftool -all= image.png` to strip EXIF data as well.

## Banned Phrases

The following phrases are banned from all docs because they signal hype without substance:

- `revolutionary`
- `game-changing`, `game changer`
- `next-generation`, `next generation`
- `state-of-the-art`, `state of the art`
- `groundbreaking`
- `cutting-edge`, `cutting edge`
- `world-class`, `world class`
- `best-in-class`, `best in class`
- `industry-leading`, `industry leading`
- `unprecedented`
- `unparalleled`
- `paradigm shift`
- `disruptive`
- `transformative`
- `magical`
- `seamlessly`
- `harness the power`
- `unlock the potential`
- `the future of`

Replace each banned phrase with a concrete description of what the feature actually does.

---

> AI-authored: this document was generated or revised by an AI agent.
