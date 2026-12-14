export interface VerifyProxyOptions {
  proxyUrl: string;
  proxyToken?: string;
  /** Default https://baominhchu.github.io */
  origin?: string;
  /** Also request a real WAV from /api/speak (spends one Gemini request). */
  speak?: boolean;
  fetchImpl?: typeof fetch;
}
export interface VerifyProxyHealth {
  status: number;
  ok: boolean;
  keyConfigured?: boolean;
  authRequired?: boolean;
  model?: string;
  fallbackModel?: string | null;
  limits?: { maxRpm: number; maxRpd: number; usedToday: number };
  uptimeSec?: number;
}
export interface VerifySpeakProof {
  status: number;
  ok: boolean;
  contentType: string | null;
  wavBytes: number;
  validWavHeader: boolean;
  modelUsed: string | null;
  sampleRate: number | null;
  elapsedMs: number;
  fallback: string | null;
  error: string | null;
}
export interface VerifyProxyResult {
  ok: boolean;
  proxyUrl: string;
  health: VerifyProxyHealth;
  corsOk: boolean;
  authGateOk: boolean | null;
  speakProof: VerifySpeakProof | null;
  errors: string[];
}
export declare function verifyProxy(options: VerifyProxyOptions): Promise<VerifyProxyResult>;
