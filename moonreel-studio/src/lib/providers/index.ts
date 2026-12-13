import { ComfyUiExternalProvider, type ComfyUiProviderOptions } from "./comfyui-adapter";
import { MockDeterministicProvider, type MockFaultScenario } from "./mock-provider";
import { Muse2ApiProvider, MuseError } from "./muse2api";
import type { ExtendedGenerationProvider } from "./types";

let provider: Muse2ApiProvider | undefined;

const globalForProvider = globalThis as unknown as {
  runtimeProviderOverride?: ExtendedGenerationProvider | null;
};

/**
 * Sets an optional runtime/test generation provider override (e.g., `MockDeterministicProvider`
 * for automated CI & `pg-boss` worker integration tests while live generation awaits owner authorization).
 * When `null` (default in production), MoonReel uses `Muse2ApiProvider`.
 */
export function setRuntimeGenerationProviderOverride(
  override: ExtendedGenerationProvider | null,
): void {
  globalForProvider.runtimeProviderOverride = override;
}

export function getRuntimeGenerationProviderOverride(): ExtendedGenerationProvider | null {
  return globalForProvider.runtimeProviderOverride ?? null;
}

/**
 * The active default generation backend.
 * Muse (`muse2api`) remains the unwavering default provider across MoonReel unless an explicit
 * test/mock runtime override is active.
 */
export function getProvider(): Muse2ApiProvider {
  if (globalForProvider.runtimeProviderOverride) {
    return globalForProvider.runtimeProviderOverride as unknown as Muse2ApiProvider;
  }
  provider ??= new Muse2ApiProvider();
  return provider;
}

export interface ResolveProviderOptions {
  comfyOptions?: ComfyUiProviderOptions;
  mockScenario?: MockFaultScenario;
  explicitUserApprovedProviderSwitch?: boolean;
  customProviderOverride?: ExtendedGenerationProvider;
}

/**
 * Resolves a concrete `GenerationProvider` by provider ID or profile ID while
 * enforcing Muse-first safety rules:
 * - Never switches automatically to paid external APIs.
 * - Rejects reference-only documentation profiles (`muse-web-reference-only`).
 * - Requires explicit user approval or policy authorization for non-default providers.
 */
export function resolveGenerationProvider(
  providerOrProfileId = "muse2api",
  options: ResolveProviderOptions = {},
): ExtendedGenerationProvider {
  if (options.customProviderOverride) {
    return options.customProviderOverride;
  }

  const normalized = providerOrProfileId.split(":")[0] || "muse2api";

  if (normalized === "muse-web-reference-only") {
    throw new MuseError(
      "muse-web-reference-only documents browser/Hatch CLI features (--last-frame-image, autonomous links) and is not an API provider; use muse2api with Muse-first compatible techniques.",
    );
  }

  if (normalized === "apimodels-paid-documented") {
    throw new MuseError(
      "Automatic or unapproved execution against paid external API 'apimodels.app' ($0.037/sec) is blocked by MoonReel Muse-first policy.",
    );
  }

  if (globalForProvider.runtimeProviderOverride && normalized !== "comfyui-external") {
    return globalForProvider.runtimeProviderOverride;
  }

  if (normalized === "muse2api") {
    provider ??= new Muse2ApiProvider();
    return provider;
  }

  if (normalized === "comfyui-external") {
    if (!options.explicitUserApprovedProviderSwitch) {
      throw new MuseError(
        "Routing to external ComfyUI GPU service requires explicit user selection or authorized routing policy.",
      );
    }
    return new ComfyUiExternalProvider(options.comfyOptions);
  }

  if (normalized === "mock-deterministic") {
    return new MockDeterministicProvider(options.mockScenario ?? "NONE");
  }

  throw new MuseError(`Unknown generation provider '${providerOrProfileId}'`);
}

export type {
  ExtendedGenerationProvider,
  ExtendedImageRequest,
  ExtendedVideoRequest,
  GeneratedMedia,
  GenerationProvider,
  ImageRequest,
  ProviderTaskPollResult,
  ProviderTaskSubmission,
  VideoRequest,
} from "./types";
