export const PREFERRED_TTS_MODELS: string[];
export function inspectAvailableModels(modelsJson: { models?: Array<{ name?: string }> }): {
  totalModels: number;
  selectedTtsModel: string | null;
  fallbackTtsModel: string | null;
  availableTtsModels: string[];
  availableLiveModels: string[];
};
export function preflightGeminiKey(opts?: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  totalModels?: number;
  selectedTtsModel?: string | null;
  fallbackTtsModel?: string | null;
  availableTtsModels?: string[];
  availableLiveModels?: string[];
}>;
