/** An ephemeral SDK evaluation is read-only; Management API writes remain blocked. */
export function isTransientIdentityEvaluation(body: unknown, traits: Record<string, string | number | boolean>, identity?: string): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['identifier', 'transient', 'traits'].includes(key))) return false;
  if (typeof input.identifier !== 'string' || !/^switchback-[a-z0-9_-]{1,100}$/i.test(input.identifier) || (identity !== undefined && input.identifier !== identity) || input.transient !== true) return false;
  if (!Array.isArray(input.traits) || input.traits.length !== Object.keys(traits).length) return false;
  const seen = new Set<string>();
  for (const item of input.traits) {
    if (!item || typeof item !== 'object' || Object.keys(item).some((key) => !['trait_key', 'trait_value', 'transient'].includes(key))) return false;
    if (typeof item.trait_key !== 'string' || seen.has(item.trait_key) || !Object.hasOwn(traits, item.trait_key) || item.trait_value !== traits[item.trait_key] || (item.transient !== undefined && item.transient !== true)) return false;
    seen.add(item.trait_key);
  }
  return true;
}
