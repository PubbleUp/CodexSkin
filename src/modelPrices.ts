// @author PubbleUp
// Standard text rates in USD per million tokens. Reviewed 2027-01-01.
// https://developers.openai.com/api/docs/pricing.md
// https://platform.claude.com/docs/en/about-claude/pricing
// https://ai.google.dev/gemini-api/docs/pricing
export type Rates = { input: number; cached: number; output: number };
type Preset = Rates & { model: string; long?: Rates & { above: number } };
const tier = (
  above: number,
  input: number,
  cached: number,
  output: number,
) => ({ above, input, cached, output });
const price = (
  model: string,
  input: number,
  cached: number,
  output: number,
  long?: Preset["long"],
): Preset => ({ model, input, cached, output, long });
export const catalog: Preset[] = [
  price("gpt-6.3-astra", 8, 0.4, 40, tier(272000, 16, 0.8, 60)),
  price("gpt-6.2-astra", 8, 0.4, 40, tier(272000, 16, 0.8, 60)),
  price("gpt-6.2-sol", 2, 0.1, 10, tier(272000, 4, 0.2, 15)),
  price("gpt-6.1-sol", 2, 0.1, 10, tier(272000, 4, 0.2, 15)),
  price("gpt-6.1-terra", 1, 0.05, 5, tier(272000, 2, 0.1, 7.5)),
  price("claude-opus-5-6", 4, 0.2, 20),
  price("claude-sonnet-5-6", 2, 0.1, 10),
  price("claude-opus-5-5", 4, 0.2, 20),
  price("claude-sonnet-5-5", 2, 0.1, 10),
  price("claude-haiku-5-5", 0.1, 0.01, 0.5, tier(100000, 0.5, 0.05, 2.5)),
  price("claude-fable-5-2", 8, 0.2, 40),
  price("claude-fable-5-1", 10, 0.25, 50),
  price("claude-fable-5", 10, 1, 50),
  price("gemini-4-carbon", 4, 0.2, 20),
  price("gemini-4-neon", 3, 0.15, 15),
  price("gemini-4-hydrogen", 1.5, 0.075, 7.5),
  price("gemini-helium", 1.5, 0.075, 7.5),
  price("gemini-3.5-flash-lite", 0.3, 0.03, 2.5),
  price("gemini-3.1-pro-preview", 2, 0.2, 12, tier(200000, 4, 0.4, 18)),
  price("gemini-3.1-flash-lite", 0.25, 0.025, 1.5),
  price("gemini-3-flash-preview", 0.5, 0.05, 3),
];
const known = new Map(catalog.map((p) => [p.model, p]));
export function preset(model: string) {
  const id = (model.trim().toLowerCase().split("/").pop() ?? "")
    .replace(/[-_]\d{4}-?\d{2}-?\d{2}$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/^gpt(?=6\.)/, "gpt-")
    .replace(/^(claude-(?:opus|sonnet|haiku|fable)-5)\.(\d)$/, "$1-$2")
    .replace(/^gemini-3\.1-pro-preview-customtools$/, "gemini-3.1-pro-preview");
  return known.get(id);
}
export function standard(model: string, input: number) {
  const p = preset(model);
  return p?.long && input > p.long.above ? p.long : p;
}
