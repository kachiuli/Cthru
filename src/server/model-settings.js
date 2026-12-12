export const DEFAULT_MODEL = "gpt-5-mini";

export function modelSettings(environment = process.env) {
  const apiKey = environment.OPENAI_API_KEY?.trim();
  return {
    configured: Boolean(apiKey),
    model: environment.OPENAI_MODEL?.trim() || DEFAULT_MODEL,
    provider: "openai",
  };
}
