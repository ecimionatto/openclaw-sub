// API pricing per 1M tokens (input / output) — what the user would pay without clawsub.
// All `claude` turns use Opus pricing (conservative upper-bound; actual model may be cheaper).
export const PROVIDER_PRICING = {
  claude:  { inputPerM: 15,   outputPerM: 75,  label: "Claude Opus API (est.)" },
  codex:   { inputPerM: 3,    outputPerM: 15,  label: "OpenAI GPT/Codex API" },
  agy:     { inputPerM: 1.25, outputPerM: 5,   label: "Gemini API" },
  gemini:  { inputPerM: 1.25, outputPerM: 5,   label: "Gemini API" },
  ollama:  { inputPerM: 0,    outputPerM: 0,   label: "Ollama (local, $0)" },
};

const CHARS_PER_TOKEN = 4;

const KNOWN_PROVIDERS = new Set(Object.keys(PROVIDER_PRICING));

/**
 * @param {{ providers: Record<string, { turnCount: number, promptChars: number, responseChars: number }>, firstRecordedAt: string | null, lastRecordedAt: string | null }} savingsStats
 * @param {{ now?: Date, noCost?: boolean }} [opts]
 * @returns {{ totalSavedUsd?: number, byProvider: object[], dailyAvgUsd?: number, monthlyProjectionUsd?: number, daysTracked: number, turnsTracked: number, provenance: object }}
 */
export function computeSavings(savingsStats, { now = new Date(), noCost = false } = {}) {
  const { providers = {}, firstRecordedAt } = savingsStats || {};

  let totalSavedUsd = 0;
  let turnsTracked = 0;
  const byProvider = [];

  for (const [id, stats] of Object.entries(providers)) {
    const pricingKnown = KNOWN_PROVIDERS.has(id);
    turnsTracked += stats.turnCount || 0;

    if (!pricingKnown) {
      byProvider.push({
        provider: id,
        label: "unknown provider",
        turnCount: stats.turnCount || 0,
        inputTokens: Math.round((stats.promptChars || 0) / CHARS_PER_TOKEN),
        outputTokens: Math.round((stats.responseChars || 0) / CHARS_PER_TOKEN),
        ...(noCost ? {} : { savedUsd: null }),
        pricingKnown: false,
      });
      continue;
    }

    const pricing = PROVIDER_PRICING[id];
    const inputTokens = (stats.promptChars || 0) / CHARS_PER_TOKEN;
    const outputTokens = (stats.responseChars || 0) / CHARS_PER_TOKEN;
    const savedUsd =
      (inputTokens / 1_000_000) * pricing.inputPerM +
      (outputTokens / 1_000_000) * pricing.outputPerM;
    totalSavedUsd += savedUsd;
    byProvider.push({
      provider: id,
      label: pricing.label,
      turnCount: stats.turnCount || 0,
      inputTokens: Math.round(inputTokens),
      outputTokens: Math.round(outputTokens),
      ...(noCost ? {} : { savedUsd: Math.round(savedUsd * 10000) / 10000 }),
      pricingKnown: true,
    });
  }

  // Measure window from first recorded turn to now so idle time counts against projections.
  const first = firstRecordedAt ? new Date(firstRecordedAt) : null;
  const daysTracked = first
    ? Math.max(1, (now.getTime() - first.getTime()) / 86_400_000)
    : 1;

  const dailyAvgUsd = totalSavedUsd / daysTracked;
  const monthlyProjectionUsd = dailyAvgUsd * 30;

  const byRole = [];
  if (savingsStats?.byRole) {
    for (const [roleName, stats] of Object.entries(savingsStats.byRole)) {
      byRole.push({
        role: roleName,
        turnCount: stats.turnCount || 0,
        promptChars: stats.promptChars || 0,
        responseChars: stats.responseChars || 0,
      });
    }
  }

  return {
    ...(noCost ? {} : {
      totalSavedUsd: Math.round(totalSavedUsd * 10000) / 10000,
      dailyAvgUsd: Math.round(dailyAvgUsd * 10000) / 10000,
      monthlyProjectionUsd: Math.round(monthlyProjectionUsd * 100) / 100,
    }),
    byProvider,
    byRole,
    daysTracked: Math.round(daysTracked * 10) / 10,
    turnsTracked,
    provenance: {
      tokenHeuristic: "chars/4",
      charsPerToken: CHARS_PER_TOKEN,
      ...(noCost ? {} : {
        pricingRates: Object.fromEntries(
          Object.entries(PROVIDER_PRICING).map(([k, v]) => [k, { inputPerM: v.inputPerM, outputPerM: v.outputPerM }])
        ),
      }),
      disclaimer: "estimated API-equivalent cost; subscription fees and cache/tool overhead excluded",
    },
  };
}
