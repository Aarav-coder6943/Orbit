// Token budgets for OpenRouter calls (ORBIT 6.0 Stage 0).
//
// Chat replies stay short (900). Cron compositions (briefing, discovery,
// weekly) get 2000: reasoning models sometimes spend the entire budget
// before emitting any visible content — finish_reason=length with an empty
// message — which silently failed the discovery cron on 8 of 9 days in
// Dec 2026 and several briefings. One doubling retry (up to the cap)
// covers the remainder before the fallback model is tried.

export const CHAT_MAX_TOKENS = 900;
export const CRON_MAX_TOKENS = 2000;
export const TOKEN_BUDGET_CAP = 4000;

/**
 * Next budget to try after an EMPTY response, or null to give up on this
 * model. Only a truncated generation (`finish_reason=length`) earns a
 * retry, and only once per model.
 */
export function nextTokenBudget(finishReason: string | undefined, current: number, alreadyRetried: boolean): number | null {
  if (finishReason !== "length" || alreadyRetried || current >= TOKEN_BUDGET_CAP) return null;
  return Math.min(current * 2, TOKEN_BUDGET_CAP);
}
