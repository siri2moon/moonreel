import type { AspectRatio } from "@/db/schema";

export type ArtifactClassification = "MOCK" | "PREVIEW" | "LIVE_PRODUCTION";

export interface GeneratedMedia {
  data: Buffer;
  /** File extension including the dot, e.g. `.png` or `.mp4`. */
  ext: string;
  /** Explicit MOCK provenance & artistic-quality prohibition. */
  isMock?: boolean;
  artifactClassification?: ArtifactClassification;
  artisticQualityClaimable?: boolean;
}

export interface ImageRequest {
  prompt: string;
  aspectRatio: AspectRatio | "1:1";
  /** Optional reference image as a data URL or http(s) URL. */
  referenceImage?: string;
}

export interface VideoRequest {
  prompt: string;
  aspectRatio: AspectRatio;
  durationSeconds: number;
  /** Optional first frame as a data URL or http(s) URL. */
  firstFrame?: string;
}

/**
 * Everything the pipeline needs from a generation backend. Muse is the first
 * implementation; other providers (ComfyUI external service, ...) plug in here.
 */
export interface GenerationProvider {
  readonly name: string;
  chat(prompt: string): Promise<string>;
  generateImage(req: ImageRequest): Promise<GeneratedMedia>;
  generateVideo(req: VideoRequest): Promise<GeneratedMedia>;
}

/**
 * additive extensions preserving 100% backward compatibility with GenerationProvider.
 */
export interface ExtendedImageRequest extends ImageRequest {
  negativePrompt?: string;
  seed?: number;
  referenceImages?: string[];
  width?: number;
  height?: number;
  workflowTemplateSlug?: string;
  idempotencyKey?: string;
}

export interface ExtendedVideoRequest extends VideoRequest {
  negativePrompt?: string;
  seed?: number;
  lastFrame?: string;
  referenceImages?: string[];
  width?: number;
  height?: number;
  fps?: number;
  workflowTemplateSlug?: string;
  idempotencyKey?: string;
}

export interface ProviderTaskSubmission {
  providerTaskId: string;
  immediateMedia?: GeneratedMedia;
}

export interface ProviderTaskPollResult {
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  media?: GeneratedMedia;
  error?: string;
}

export interface ExtendedGenerationProvider extends GenerationProvider {
  readonly profileId?: string;
  submitImageTask?(req: ExtendedImageRequest): Promise<ProviderTaskSubmission>;
  pollImageTask?(providerTaskId: string): Promise<ProviderTaskPollResult>;
  submitVideoTask?(req: ExtendedVideoRequest): Promise<ProviderTaskSubmission>;
  pollVideoTask?(providerTaskId: string): Promise<ProviderTaskPollResult>;
  cancelTask?(providerTaskId: string): Promise<{ cancelled: boolean; mechanism: string }>;
}
