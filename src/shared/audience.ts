/** Only our synthetic local samples opt into these demonstration traits. */
export function sampleAudienceTraits(address: string): Record<string, string> {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !['4175', '4176'].includes(url.port)) return {};
    return { switchback_cohort: url.searchParams.get('switchback_cohort') === 'qa' ? 'qa' : 'standard' };
  } catch { return {}; }
}

export function isSafeSampleAudienceQuery(address: string): boolean {
  try {
    const url = new URL(address);
    const entries = [...url.searchParams.entries()];
    return Boolean(sampleAudienceTraits(address).switchback_cohort) && !url.hash && entries.length === 1 && entries[0][0] === 'switchback_cohort' && ['standard', 'qa'].includes(entries[0][1]);
  } catch { return false; }
}

export function checkoutRemoteConfig(value: unknown): { taxRate: number; delivery: string } {
  const fallback = { taxRate: 0.09, delivery: 'Standard delivery' };
  if (typeof value !== 'string') return fallback;
  try {
    const config = JSON.parse(value);
    if (!config || typeof config !== 'object' || typeof config.taxRate !== 'number' || !Number.isFinite(config.taxRate) || config.taxRate < 0 || config.taxRate > 1 || typeof config.delivery !== 'string') return fallback;
    return { taxRate: config.taxRate, delivery: config.delivery.slice(0, 64) };
  } catch { return fallback; }
}
