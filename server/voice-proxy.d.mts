export declare const ALLOWED_VOICES: string[];
export declare const DEFAULT_VOICE: string;
export declare function pcm16ToWav(pcmBuffer: Uint8Array, sampleRate?: number): Uint8Array;
export declare function redactSecret(text: unknown, secret?: string): string;
export interface VoiceProxyOptions {
  basePath?: string;
  apiKey?: string;
  proxyToken?: string;
  model?: string;
  /** Retried once on HTTP 404 from the primary model. "" disables. Default gemini-3.8-flash-lite-tts. */
  fallbackModel?: string;
  allowedOrigins?: string[];
  maxRpm?: number;
  maxRpd?: number;
  fetchImpl?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<unknown>;
}
export interface VoiceProxyServer {
  listen(port: number, host: string, cb?: () => void): unknown;
  close(cb?: () => void): unknown;
  address(): { port: number } | string | null;
}
export declare function createVoiceProxyServer(options?: VoiceProxyOptions): VoiceProxyServer;

export function readSecretEnv(env: Record<string, string | undefined> | undefined, name: string, readFile?: (p: string, enc: string) => string): string;

export function createVoiceProxyHandler(options?: VoiceProxyOptions): (req: unknown, res: unknown) => Promise<void>;
