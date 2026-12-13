import crypto from "node:crypto";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  comfyModelLicenseEntrySchema,
  comfyWorkflowTemplateSchema,
  type ComfyModelLicenseEntry,
  type ComfyWorkflowTemplate,
} from "@/lib/generation/schema";
import type {
  ExtendedGenerationProvider,
  ExtendedImageRequest,
  ExtendedVideoRequest,
  GeneratedMedia,
  ProviderTaskPollResult,
  ProviderTaskSubmission,
} from "./types";

/**
 * OPTIONAL EXTERNAL COMFYUI ADAPTER
 *
 * STRICT ARCHITECTURAL & LICENSE BOUNDARY:
 * - ComfyUI (https://github.com/Comfy-Org/ComfyUI, GPL-3.0) is NEVER merged or imported into Next.js.
 * - Communicates exclusively over standard HTTP REST (/system_stats, /features, /object_info,
 *   /models, /upload/image, /prompt, /history/{id}, /queue, /api/jobs/{id}/cancel, /interrupt, /view).
 * - NEVER installs arbitrary custom nodes automatically.
 * - Enforces an explicit node-class allowlist (`DEFAULT_ALLOWED_COMFYUI_NODES`) and documents
 *   model weights licenses separately from the ComfyUI server binary.
 */

export class ComfyUiError extends Error {
  constructor(
    message: string,
    readonly code:
      | "ENDPOINT_INVALID"
      | "NETWORK_UNREACHABLE"
      | "UNAPPROVED_CUSTOM_NODE"
      | "MISSING_MODEL_OR_NODE"
      | "WORKFLOW_INVALID"
      | "EXECUTION_FAILED"
      | "GPU_OOM"
      | "TIMEOUT",
  ) {
    super(message);
    this.name = "ComfyUiError";
  }
}

/**
 * Explicit allowlist of reviewed standard ComfyUI core & video nodes.
 * Arbitrary third-party script/shell/custom nodes are rejected unless explicitly added by owner policy.
 */
export const DEFAULT_ALLOWED_COMFYUI_NODES = new Set<string>([
  "CheckpointLoaderSimple",
  "UNETLoader",
  "CLIPLoader",
  "DualCLIPLoader",
  "VAELoader",
  "LoraLoader",
  "CLIPTextEncode",
  "ConditioningZeroOut",
  "EmptyLatentImage",
  "EmptySD3LatentImage",
  "EmptyHunyuanLatentVideo",
  "WanImageToVideo",
  "LoadImage",
  "ImageScale",
  "ImageScaleToTotalPixels",
  "KSampler",
  "KSamplerAdvanced",
  "SamplerCustomAdvanced",
  "BasicScheduler",
  "KSamplerSelect",
  "RandomNoise",
  "BasicGuider",
  "ModelSamplingSD3",
  "VAEDecode",
  "VAEEncode",
  "SaveImage",
  "PreviewImage",
  "SaveAnimatedWEBP",
  "SaveWEBM",
  "CreateVideo",
  "SaveVideo",
]);

/**
 * Separate Model Weights License Documentation Registry (distinct from ComfyUI GPL-3.0 engine).
 */
export const COMFYUI_MODEL_LICENSE_CATALOG: ComfyModelLicenseEntry[] = [
  comfyModelLicenseEntrySchema.parse({
    modelFilenamePattern: "wan2.1_i2v_720p_14B_fp8_e4m3fn.safetensors",
    family: "Alibaba Wan 2.1 I2V 14B",
    modality: "image-to-video",
    spdxOrLicenseName: "Apache-2.0",
    commercialUseAllowed: true,
    attributionRequired: true,
    licenseUrl: "https://huggingface.co/Wan-AI/Wan2.1-I2V-14B-720P/blob/main/LICENSE.txt",
    notes: "Permissive Apache-2.0 video weights; requires >=16-24GB GPU VRAM on external ComfyUI worker.",
  }),
  comfyModelLicenseEntrySchema.parse({
    modelFilenamePattern: "wan2.1_t2v_1.3B_fp16.safetensors",
    family: "Alibaba Wan 2.1 T2V 1.3B",
    modality: "text-to-video",
    spdxOrLicenseName: "Apache-2.0",
    commercialUseAllowed: true,
    attributionRequired: true,
    licenseUrl: "https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B/blob/main/LICENSE.txt",
    notes: "Lightweight Apache-2.0 video weights suitable for >=8-12GB GPU VRAM.",
  }),
  comfyModelLicenseEntrySchema.parse({
    modelFilenamePattern: "flux1-schnell-fp8.safetensors",
    family: "Black Forest Labs FLUX.1 [schnell]",
    modality: "text-to-image",
    spdxOrLicenseName: "Apache-2.0",
    commercialUseAllowed: true,
    attributionRequired: true,
    licenseUrl: "https://huggingface.co/black-forest-labs/FLUX.1-schnell/blob/main/LICENSE.md",
    notes: "Apache-2.0 keyframe generator; commercial outputs permitted.",
  }),
  comfyModelLicenseEntrySchema.parse({
    modelFilenamePattern: "flux1-dev.safetensors",
    family: "Black Forest Labs FLUX.1 [dev]",
    modality: "text-to-image",
    spdxOrLicenseName: "FLUX.1-dev Non-Commercial License",
    commercialUseAllowed: false,
    attributionRequired: true,
    licenseUrl: "https://huggingface.co/black-forest-labs/FLUX.1-dev/blob/main/LICENSE.md",
    notes: "Non-commercial research weights unless separate commercial license is held by operator.",
  }),
  comfyModelLicenseEntrySchema.parse({
    modelFilenamePattern: "sd_xl_base_1.0.safetensors",
    family: "Stability AI SDXL Base 1.0",
    modality: "text-to-image",
    spdxOrLicenseName: "CreativeML-OpenRAIL++-M",
    commercialUseAllowed: true,
    attributionRequired: true,
    licenseUrl: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/blob/main/LICENSE.md",
    notes: "OpenRAIL++-M weights with standard use-based restrictions.",
  }),
];

/**
 * Built-in Validated ComfyUI Workflow Templates (API DAG format)
 */
export const BUILTIN_COMFYUI_WORKFLOW_TEMPLATES: ComfyWorkflowTemplate[] = [
  comfyWorkflowTemplateSchema.parse({
    schemaVersion: "5.0",
    templateSlug: "comfy-core-t2i-keyframe-v1",
    name: "Core Keyframe Text-to-Image (SDXL / Checkpoint)",
    packetKind: "KEYFRAME",
    description:
      "Validated core-nodes-only keyframe generator using CheckpointLoaderSimple, CLIPTextEncode, KSampler, VAEDecode, and SaveImage.",
    requiredNodes: [
      "CheckpointLoaderSimple",
      "CLIPTextEncode",
      "EmptyLatentImage",
      "KSampler",
      "VAEDecode",
      "SaveImage",
    ],
    requiredModels: ["sd_xl_base_1.0.safetensors"],
    supportedPlaceholders: [
      "{{MODEL_NAME}}",
      "{{PROMPT}}",
      "{{NEGATIVE_PROMPT}}",
      "{{WIDTH}}",
      "{{HEIGHT}}",
      "{{SEED}}",
      "{{STEPS}}",
      "{{CFG}}",
    ],
    allowlistValidated: true,
    workflowApiJson: {
      "1": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "{{MODEL_NAME}}" },
      },
      "2": {
        class_type: "CLIPTextEncode",
        inputs: { text: "{{PROMPT}}", clip: ["1", 1] },
      },
      "3": {
        class_type: "CLIPTextEncode",
        inputs: { text: "{{NEGATIVE_PROMPT}}", clip: ["1", 1] },
      },
      "4": {
        class_type: "EmptyLatentImage",
        inputs: { width: "{{WIDTH}}", height: "{{HEIGHT}}", batch_size: 1 },
      },
      "5": {
        class_type: "KSampler",
        inputs: {
          seed: "{{SEED}}",
          steps: "{{STEPS}}",
          cfg: "{{CFG}}",
          sampler_name: "euler",
          scheduler: "normal",
          denoise: 1,
          model: ["1", 0],
          positive: ["2", 0],
          negative: ["3", 0],
          latent_image: ["4", 0],
        },
      },
      "6": {
        class_type: "VAEDecode",
        inputs: { samples: ["5", 0], vae: ["1", 2] },
      },
      "7": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "moonreel_keyframe", images: ["6", 0] },
      },
    },
  }),
  comfyWorkflowTemplateSchema.parse({
    schemaVersion: "5.0",
    templateSlug: "comfy-wan21-i2v-clip-v1",
    name: "Wan 2.1 Image-to-Video Clip (Core Nodes)",
    packetKind: "VIDEO",
    description:
      "Validated core-nodes Wan 2.1 Image-to-Video workflow exporting animated WebP/Video without third-party custom node execution.",
    requiredNodes: [
      "UNETLoader",
      "CLIPLoader",
      "VAELoader",
      "LoadImage",
      "CLIPTextEncode",
      "WanImageToVideo",
      "KSampler",
      "VAEDecode",
      "SaveAnimatedWEBP",
    ],
    requiredModels: ["wan2.1_i2v_720p_14B_fp8_e4m3fn.safetensors"],
    supportedPlaceholders: [
      "{{MODEL_NAME}}",
      "{{INPUT_IMAGE}}",
      "{{PROMPT}}",
      "{{NEGATIVE_PROMPT}}",
      "{{WIDTH}}",
      "{{HEIGHT}}",
      "{{FRAMES}}",
      "{{FPS}}",
      "{{SEED}}",
      "{{STEPS}}",
      "{{CFG}}",
    ],
    allowlistValidated: true,
    workflowApiJson: {
      "1": {
        class_type: "UNETLoader",
        inputs: { unet_name: "{{MODEL_NAME}}", weight_dtype: "fp8_e4m3fn" },
      },
      "2": {
        class_type: "CLIPLoader",
        inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan" },
      },
      "3": {
        class_type: "VAELoader",
        inputs: { vae_name: "wan_2.1_vae.safetensors" },
      },
      "4": {
        class_type: "LoadImage",
        inputs: { image: "{{INPUT_IMAGE}}" },
      },
      "5": {
        class_type: "CLIPTextEncode",
        inputs: { text: "{{PROMPT}}", clip: ["2", 0] },
      },
      "6": {
        class_type: "CLIPTextEncode",
        inputs: { text: "{{NEGATIVE_PROMPT}}", clip: ["2", 0] },
      },
      "7": {
        class_type: "WanImageToVideo",
        inputs: {
          width: "{{WIDTH}}",
          height: "{{HEIGHT}}",
          length: "{{FRAMES}}",
          batch_size: 1,
          positive: ["5", 0],
          negative: ["6", 0],
          vae: ["3", 0],
          start_image: ["4", 0],
        },
      },
      "8": {
        class_type: "KSampler",
        inputs: {
          seed: "{{SEED}}",
          steps: "{{STEPS}}",
          cfg: "{{CFG}}",
          sampler_name: "uni_pc",
          scheduler: "simple",
          denoise: 1,
          model: ["1", 0],
          positive: ["7", 0],
          negative: ["7", 1],
          latent_image: ["7", 2],
        },
      },
      "9": {
        class_type: "VAEDecode",
        inputs: { samples: ["8", 0], vae: ["3", 0] },
      },
      "10": {
        class_type: "SaveAnimatedWEBP",
        inputs: {
          filename_prefix: "moonreel_clip",
          fps: "{{FPS}}",
          lossless: false,
          quality: 90,
          method: "default",
          images: ["9", 0],
        },
      },
    },
  }),
];

export interface ComfyGpuDeviceReport {
  name: string;
  type: string;
  index: number | null;
  vramTotalBytes: number;
  vramFreeBytes: number;
  torchVramTotalBytes?: number;
  torchVramFreeBytes?: number;
}

export interface ComfyServerDiscoveryReport {
  reachable: boolean;
  endpoint: string;
  latencyMs: number;
  comfyuiVersion: string | null;
  pytorchVersion: string | null;
  os: string | null;
  ramTotalBytes: number | null;
  ramFreeBytes: number | null;
  gpuDevices: ComfyGpuDeviceReport[];
  features: Record<string, unknown>;
  installedNodeCount: number;
  availableModelsByFolder: Record<string, string[]>;
  error?: string;
}

export function validateComfyEndpointUrl(rawEndpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint.trim());
  } catch {
    throw new ComfyUiError(`Invalid ComfyUI endpoint URL: ${rawEndpoint}`, "ENDPOINT_INVALID");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ComfyUiError(
      `Unsupported ComfyUI endpoint protocol '${parsed.protocol}' (must be http: or https:)`,
      "ENDPOINT_INVALID",
    );
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Validates an imported ComfyUI API workflow JSON against the node-class allowlist
 * and DAG structural integrity. Never auto-installs missing/unapproved custom nodes.
 */
export function validateAndImportComfyWorkflowJson(
  rawJsonTextOrObject: string | Record<string, unknown>,
  meta: {
    templateSlug: string;
    name: string;
    packetKind: "KEYFRAME" | "VIDEO";
    description?: string;
  },
  extraAllowedNodes: string[] = [],
): ComfyWorkflowTemplate {
  let parsedObj: unknown;
  try {
    parsedObj =
      typeof rawJsonTextOrObject === "string"
        ? JSON.parse(rawJsonTextOrObject)
        : rawJsonTextOrObject;
  } catch (err) {
    throw new ComfyUiError(
      `Invalid ComfyUI workflow JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
      "WORKFLOW_INVALID",
    );
  }

  if (!parsedObj || typeof parsedObj !== "object" || Array.isArray(parsedObj)) {
    throw new ComfyUiError("ComfyUI API workflow must be a JSON object keyed by node ID", "WORKFLOW_INVALID");
  }

  const allowlist = new Set<string>([...DEFAULT_ALLOWED_COMFYUI_NODES, ...extraAllowedNodes]);
  const nodeIds = new Set(Object.keys(parsedObj as Record<string, unknown>));
  if (nodeIds.size === 0) {
    throw new ComfyUiError("ComfyUI workflow JSON contains zero nodes", "WORKFLOW_INVALID");
  }

  const requiredNodes = new Set<string>();
  const requiredModels = new Set<string>();
  const placeholders = new Set<string>();
  const unapprovedNodes: string[] = [];

  for (const [nodeId, rawNode] of Object.entries(parsedObj as Record<string, unknown>)) {
    if (!rawNode || typeof rawNode !== "object") {
      throw new ComfyUiError(`Node '${nodeId}' is malformed`, "WORKFLOW_INVALID");
    }
    const classType = (rawNode as { class_type?: unknown }).class_type;
    const inputs = (rawNode as { inputs?: unknown }).inputs;
    if (typeof classType !== "string" || !classType.trim()) {
      throw new ComfyUiError(`Node '${nodeId}' is missing class_type`, "WORKFLOW_INVALID");
    }
    if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) {
      throw new ComfyUiError(`Node '${nodeId}' (${classType}) is missing inputs object`, "WORKFLOW_INVALID");
    }
    requiredNodes.add(classType);
    if (!allowlist.has(classType)) {
      unapprovedNodes.push(classType);
    }

    for (const [inputKey, val] of Object.entries(inputs as Record<string, unknown>)) {
      if (typeof val === "string") {
        const matches = val.match(/\{\{[A-Z0-9_]+\}\}/g);
        if (matches) {
          for (const m of matches) placeholders.add(m);
        } else if (
          (inputKey.endsWith("_name") || inputKey === "ckpt_name" || inputKey === "unet_name") &&
          /\.(safetensors|ckpt|pt|pth|gguf)$/i.test(val)
        ) {
          requiredModels.add(val);
        }
      } else if (Array.isArray(val) && val.length === 2 && typeof val[0] === "string") {
        if (!nodeIds.has(val[0])) {
          throw new ComfyUiError(
            `Node '${nodeId}' input '${inputKey}' references missing upstream node '${val[0]}'`,
            "WORKFLOW_INVALID",
          );
        }
      }
    }
  }

  if (unapprovedNodes.length > 0) {
    throw new ComfyUiError(
      `ComfyUI workflow rejected by security allowlist: unapproved custom node(s) [${[...new Set(unapprovedNodes)].join(", ")}]. Automatic custom-node installation is forbidden.`,
      "UNAPPROVED_CUSTOM_NODE",
    );
  }

  return comfyWorkflowTemplateSchema.parse({
    schemaVersion: "5.0",
    templateSlug: meta.templateSlug,
    name: meta.name,
    packetKind: meta.packetKind,
    description: meta.description ?? `Validated external ComfyUI workflow (${meta.templateSlug})`,
    requiredNodes: [...requiredNodes],
    requiredModels: [...requiredModels],
    supportedPlaceholders: [...placeholders],
    allowlistValidated: true,
    workflowApiJson: parsedObj,
  });
}

export function exportComfyWorkflowJson(template: ComfyWorkflowTemplate): string {
  return JSON.stringify(template.workflowApiJson, null, 2);
}

/**
 * Safe AST parameter substitution: walks the workflow object and replaces {{PLACEHOLDER}}
 * values with typed numbers/strings without raw JSON string concatenation.
 */
export function substituteWorkflowParameters(
  workflowApiJson: ComfyWorkflowTemplate["workflowApiJson"],
  params: Record<string, string | number | boolean>,
): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const replaceValue = (val: unknown): unknown => {
    if (typeof val === "string") {
      const exactMatch = val.match(/^\{\{([A-Z0-9_]+)\}\}$/);
      if (exactMatch && exactMatch[1] && Object.hasOwn(params, exactMatch[1])) {
        return params[exactMatch[1]];
      }
      return val.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_full, key: string) =>
        Object.hasOwn(params, key) ? String(params[key]) : _full,
      );
    }
    if (Array.isArray(val)) return val.map(replaceValue);
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = replaceValue(v);
      }
      return out;
    }
    return val;
  };

  return replaceValue(structuredClone(workflowApiJson)) as Record<
    string,
    { class_type: string; inputs: Record<string, unknown> }
  >;
}

export interface ComfyUiProviderOptions {
  baseUrl?: string;
  apiToken?: string;
  fetchImpl?: typeof fetch;
  extraAllowedNodes?: string[];
  pollIntervalMs?: number;
  deadlineMs?: number;
}

export class ComfyUiExternalProvider implements ExtendedGenerationProvider {
  readonly name = "comfyui-external";
  readonly profileId = "comfyui-external:wan21-i2v";

  private readonly endpoint: string;
  private readonly apiToken?: string;
  private readonly fetchFn: typeof fetch;
  private readonly extraAllowedNodes: string[];
  private readonly pollIntervalMs: number;
  private readonly deadlineMs: number;

  constructor(options: ComfyUiProviderOptions = {}) {
    const rawUrl =
      options.baseUrl ||
      process.env.COMFYUI_BASE_URL ||
      "http://127.0.0.1:8188";
    this.endpoint = validateComfyEndpointUrl(rawUrl);
    this.apiToken = options.apiToken || process.env.COMFYUI_API_TOKEN;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.extraAllowedNodes = options.extraAllowedNodes ?? [];
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.deadlineMs = options.deadlineMs ?? 15 * 60_000;
  }

  get baseUrl() {
    return this.endpoint;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.apiToken ? { Authorization: `Bearer ${this.apiToken}` } : {}),
      ...extra,
    };
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    body?: unknown,
    timeoutMs = 30_000,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.endpoint}${pathname}`, {
        method,
        headers: this.headers(body ? { "Content-Type": "application/json" } : undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ComfyUiError(
        `ComfyUI external service unreachable at ${this.endpoint}${pathname}: ${err instanceof Error ? err.message : String(err)}`,
        "NETWORK_UNREACHABLE",
      );
    }

    const text = await res.text();
    if (!res.ok) {
      if (/out of memory|CUDA error: out of memory|Allocation on device/i.test(text)) {
        throw new ComfyUiError(`ComfyUI GPU OOM: ${text.slice(0, 400)}`, "GPU_OOM");
      }
      throw new ComfyUiError(
        `ComfyUI ${method} ${pathname} -> ${res.status}: ${text.slice(0, 400)}`,
        res.status === 400 ? "WORKFLOW_INVALID" : "EXECUTION_FAILED",
      );
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /**
   * Connection test + Server capability, model, node, and GPU VRAM discovery
   * Verified against Comfy-Org/ComfyUI/server.py (/system_stats, /features, /object_info, /models).
   */
  async discoverServerCapabilities(): Promise<ComfyServerDiscoveryReport> {
    const started = Date.now();
    try {
      const stats = await this.requestJson<{
        system?: {
          os?: string;
          ram_total?: number;
          ram_free?: number;
          comfyui_version?: string;
          pytorch_version?: string;
        };
        devices?: {
          name?: string;
          type?: string;
          index?: number | null;
          vram_total?: number;
          vram_free?: number;
          torch_vram_total?: number;
          torch_vram_free?: number;
        }[];
      }>("GET", "/system_stats", undefined, 8_000);

      let features: Record<string, unknown> = {};
      try {
        features = await this.requestJson<Record<string, unknown>>("GET", "/features", undefined, 5_000);
      } catch {
        features = {};
      }

      let objectInfo: Record<string, unknown> = {};
      try {
        objectInfo = await this.requestJson<Record<string, unknown>>("GET", "/object_info", undefined, 10_000);
      } catch {
        objectInfo = {};
      }

      const availableModelsByFolder: Record<string, string[]> = {};
      for (const folder of ["checkpoints", "diffusion_models", "vae", "clip"]) {
        try {
          const list = await this.requestJson<string[]>("GET", `/models/${folder}`, undefined, 5_000);
          if (Array.isArray(list)) availableModelsByFolder[folder] = list;
        } catch {
          availableModelsByFolder[folder] = [];
        }
      }

      return {
        reachable: true,
        endpoint: this.endpoint,
        latencyMs: Math.max(1, Date.now() - started),
        comfyuiVersion: stats.system?.comfyui_version ?? null,
        pytorchVersion: stats.system?.pytorch_version ?? null,
        os: stats.system?.os ?? null,
        ramTotalBytes: stats.system?.ram_total ?? null,
        ramFreeBytes: stats.system?.ram_free ?? null,
        gpuDevices: (stats.devices ?? []).map((d) => ({
          name: d.name ?? "unknown",
          type: d.type ?? "unknown",
          index: d.index ?? null,
          vramTotalBytes: d.vram_total ?? 0,
          vramFreeBytes: d.vram_free ?? 0,
          torchVramTotalBytes: d.torch_vram_total,
          torchVramFreeBytes: d.torch_vram_free,
        })),
        features,
        installedNodeCount: Object.keys(objectInfo).length,
        availableModelsByFolder,
      };
    } catch (err) {
      return {
        reachable: false,
        endpoint: this.endpoint,
        latencyMs: Math.max(1, Date.now() - started),
        comfyuiVersion: null,
        pytorchVersion: null,
        os: null,
        ramTotalBytes: null,
        ramFreeBytes: null,
        gpuDevices: [],
        features: {},
        installedNodeCount: 0,
        availableModelsByFolder: {},
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Checks whether all required nodes and models of a workflow template exist on the remote server.
   */
  async verifyTemplateAvailability(template: ComfyWorkflowTemplate): Promise<{
    ready: boolean;
    missingNodes: string[];
    missingModels: string[];
    unapprovedNodes: string[];
  }> {
    const allowlist = new Set<string>([...DEFAULT_ALLOWED_COMFYUI_NODES, ...this.extraAllowedNodes]);
    const unapprovedNodes = template.requiredNodes.filter((n) => !allowlist.has(n));
    const objectInfo = await this.requestJson<Record<string, unknown>>("GET", "/object_info");
    const installedNodes = new Set(Object.keys(objectInfo));
    const missingNodes = template.requiredNodes.filter((n) => !installedNodes.has(n));

    const allRemoteModels = new Set<string>();
    for (const folder of ["checkpoints", "diffusion_models", "vae", "clip"]) {
      try {
        const list = await this.requestJson<string[]>("GET", `/models/${folder}`);
        for (const item of list) allRemoteModels.add(item);
      } catch {
        // ignore absent folder
      }
    }
    const missingModels = template.requiredModels.filter(
      (m) => allRemoteModels.size > 0 && !allRemoteModels.has(m),
    );

    return {
      ready: unapprovedNodes.length === 0 && missingNodes.length === 0 && missingModels.length === 0,
      missingNodes,
      missingModels,
      unapprovedNodes,
    };
  }

  private async uploadReferenceImageIfNeeded(dataUrlOrHttpUrl?: string): Promise<string> {
    if (!dataUrlOrHttpUrl) return "moonreel_placeholder.png";
    let bytes: Buffer;
    let mime = "image/png";
    if (dataUrlOrHttpUrl.startsWith("data:")) {
      const comma = dataUrlOrHttpUrl.indexOf(",");
      const header = dataUrlOrHttpUrl.slice(5, comma);
      mime = header.split(";")[0] || "image/png";
      bytes = Buffer.from(dataUrlOrHttpUrl.slice(comma + 1), "base64");
    } else {
      const res = await this.fetchFn(dataUrlOrHttpUrl, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) {
        throw new ComfyUiError(`Failed to fetch reference image: ${res.status}`, "WORKFLOW_INVALID");
      }
      mime = res.headers.get("content-type") || "image/png";
      bytes = Buffer.from(await res.arrayBuffer());
    }

    const ext = mime.includes("webp") ? ".webp" : mime.includes("jpeg") ? ".jpg" : ".png";
    const filename = `moonreel_ref_${crypto.randomUUID().slice(0, 8)}${ext}`;
    const form = new FormData();
    form.append("image", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    form.append("overwrite", "true");

    const res = await this.fetchFn(`${this.endpoint}/upload/image`, {
      method: "POST",
      headers: this.headers(),
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new ComfyUiError(`ComfyUI /upload/image failed: ${res.status}`, "EXECUTION_FAILED");
    }
    const uploaded = (await res.json()) as { name?: string };
    return uploaded.name || filename;
  }

  async chat(): Promise<string> {
    throw new ComfyUiError(
      "ComfyUI is a visual/video generation engine and does not serve LLM chat completions; keep script writing on Muse or Cloudflare AI Gateway.",
      "WORKFLOW_INVALID",
    );
  }

  async submitImageTask(req: ExtendedImageRequest): Promise<ProviderTaskSubmission> {
    const template =
      BUILTIN_COMFYUI_WORKFLOW_TEMPLATES.find(
        (t) => t.templateSlug === (req.workflowTemplateSlug || "comfy-core-t2i-keyframe-v1"),
      ) ?? BUILTIN_COMFYUI_WORKFLOW_TEMPLATES[0]!;

    validateAndImportComfyWorkflowJson(
      template.workflowApiJson,
      {
        templateSlug: template.templateSlug,
        name: template.name,
        packetKind: "KEYFRAME",
      },
      this.extraAllowedNodes,
    );

    const width = req.width ?? (req.aspectRatio === "9:16" ? 720 : req.aspectRatio === "1:1" ? 1024 : 1280);
    const height = req.height ?? (req.aspectRatio === "9:16" ? 1280 : req.aspectRatio === "1:1" ? 1024 : 720);

    const promptGraph = substituteWorkflowParameters(template.workflowApiJson, {
      MODEL_NAME: "sd_xl_base_1.0.safetensors",
      PROMPT: req.prompt,
      NEGATIVE_PROMPT: req.negativePrompt ?? "extra fingers, morphing face, watermark, text",
      WIDTH: width,
      HEIGHT: height,
      SEED: req.seed ?? 42,
      STEPS: 24,
      CFG: 7.0,
    });

    const promptId = crypto.randomUUID();
    const submitted = await this.requestJson<{ prompt_id?: string }>("POST", "/prompt", {
      prompt_id: promptId,
      client_id: "moonreel-studio-v5",
      prompt: promptGraph,
    });

    return { providerTaskId: submitted.prompt_id ?? promptId };
  }

  async submitVideoTask(req: ExtendedVideoRequest): Promise<ProviderTaskSubmission> {
    const template =
      BUILTIN_COMFYUI_WORKFLOW_TEMPLATES.find(
        (t) => t.templateSlug === (req.workflowTemplateSlug || "comfy-wan21-i2v-clip-v1"),
      ) ?? BUILTIN_COMFYUI_WORKFLOW_TEMPLATES[1]!;

    validateAndImportComfyWorkflowJson(
      template.workflowApiJson,
      {
        templateSlug: template.templateSlug,
        name: template.name,
        packetKind: "VIDEO",
      },
      this.extraAllowedNodes,
    );

    const uploadedImageName = await this.uploadReferenceImageIfNeeded(req.firstFrame);
    const width = req.width ?? (req.aspectRatio === "9:16" ? 720 : 1280);
    const height = req.height ?? (req.aspectRatio === "9:16" ? 1280 : 720);
    const fps = req.fps ?? 16;
    const frames = Math.max(17, Math.round(req.durationSeconds * fps) + 1);

    const promptGraph = substituteWorkflowParameters(template.workflowApiJson, {
      MODEL_NAME: "wan2.1_i2v_720p_14B_fp8_e4m3fn.safetensors",
      INPUT_IMAGE: uploadedImageName,
      PROMPT: req.prompt,
      NEGATIVE_PROMPT: req.negativePrompt ?? "morphing face, extra limbs, watermark, camera jitter",
      WIDTH: width,
      HEIGHT: height,
      FRAMES: frames,
      FPS: fps,
      SEED: req.seed ?? 42,
      STEPS: 20,
      CFG: 6.0,
    });

    const promptId = crypto.randomUUID();
    const submitted = await this.requestJson<{ prompt_id?: string }>("POST", "/prompt", {
      prompt_id: promptId,
      client_id: "moonreel-studio-v5",
      prompt: promptGraph,
    });

    return { providerTaskId: submitted.prompt_id ?? promptId };
  }

  private async pollHistoryArtifact(
    providerTaskId: string,
    fallbackExt: string,
  ): Promise<ProviderTaskPollResult> {
    const history = await this.requestJson<
      Record<
        string,
        {
          status?: { status_str?: string; completed?: boolean; messages?: unknown[] };
          outputs?: Record<
            string,
            {
              images?: { filename: string; subfolder?: string; type?: string }[];
              videos?: { filename: string; subfolder?: string; type?: string }[];
              gifs?: { filename: string; subfolder?: string; type?: string }[];
            }
          >;
        }
      >
    >("GET", `/history/${providerTaskId}`);

    const entry = history[providerTaskId];
    if (!entry) {
      const queue = await this.requestJson<{
        queue_running?: unknown[][];
        queue_pending?: unknown[][];
      }>("GET", "/queue");
      const running = (queue.queue_running ?? []).some((item) => item[1] === providerTaskId);
      const pending = (queue.queue_pending ?? []).some((item) => item[1] === providerTaskId);
      if (running) return { status: "running" };
      if (pending) return { status: "pending" };
      return { status: "pending" };
    }

    if (entry.status?.status_str === "error") {
      return {
        status: "failed",
        error: `ComfyUI workflow error on ${providerTaskId}: ${JSON.stringify(entry.status.messages ?? [])}`,
      };
    }

    const outputs = Object.values(entry.outputs ?? {});
    const allArtifacts = outputs.flatMap((o) => [
      ...(o.videos ?? []),
      ...(o.gifs ?? []),
      ...(o.images ?? []),
    ]);
    const artifact = allArtifacts[0];
    if (!artifact) {
      return entry.status?.completed
        ? { status: "failed", error: "ComfyUI task completed without output media" }
        : { status: "running" };
    }

    const query = new URLSearchParams({
      filename: artifact.filename,
      subfolder: artifact.subfolder ?? "",
      type: artifact.type ?? "output",
    });
    const viewRes = await this.fetchFn(`${this.endpoint}/view?${query.toString()}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(60_000),
    });
    if (!viewRes.ok) {
      return { status: "failed", error: `ComfyUI /view download failed: ${viewRes.status}` };
    }
    const ext = path.extname(artifact.filename).toLowerCase() || fallbackExt;
    return {
      status: "completed",
      media: { data: Buffer.from(await viewRes.arrayBuffer()), ext },
    };
  }

  async pollImageTask(providerTaskId: string): Promise<ProviderTaskPollResult> {
    return this.pollHistoryArtifact(providerTaskId, ".png");
  }

  async pollVideoTask(providerTaskId: string): Promise<ProviderTaskPollResult> {
    return this.pollHistoryArtifact(providerTaskId, ".webp");
  }

  /**
   * Cancels a queued or running ComfyUI prompt using ComfyUI's verified idempotent
   * POST /api/jobs/{job_id}/cancel endpoint, with fallback to POST /interrupt + POST /queue.
   */
  async cancelTask(providerTaskId: string): Promise<{ cancelled: boolean; mechanism: string }> {
    try {
      const res = await this.requestJson<{ cancelled?: boolean }>(
        "POST",
        `/api/jobs/${providerTaskId}/cancel`,
        {},
      );
      if (typeof res.cancelled === "boolean") {
        return { cancelled: res.cancelled, mechanism: "POST /api/jobs/{job_id}/cancel" };
      }
    } catch {
      // Fallback for older ComfyUI servers prior to /api/jobs/{id}/cancel
    }

    await this.requestJson("POST", "/queue", { delete: [providerTaskId] });
    await this.requestJson("POST", "/interrupt", { prompt_id: providerTaskId });
    return { cancelled: true, mechanism: "POST /queue + POST /interrupt" };
  }

  async generateImage(req: ExtendedImageRequest): Promise<GeneratedMedia> {
    const { providerTaskId } = await this.submitImageTask(req);
    const deadline = Date.now() + this.deadlineMs;
    while (Date.now() < deadline) {
      const polled = await this.pollImageTask(providerTaskId);
      if (polled.status === "completed" && polled.media) return polled.media;
      if (polled.status === "failed") {
        throw new ComfyUiError(polled.error ?? "ComfyUI image failed", "EXECUTION_FAILED");
      }
      if (polled.status === "cancelled") {
        throw new ComfyUiError("ComfyUI image task cancelled", "EXECUTION_FAILED");
      }
      await sleep(this.pollIntervalMs);
    }
    throw new ComfyUiError(`ComfyUI image timed out (${providerTaskId})`, "TIMEOUT");
  }

  async generateVideo(req: ExtendedVideoRequest): Promise<GeneratedMedia> {
    const { providerTaskId } = await this.submitVideoTask(req);
    const deadline = Date.now() + this.deadlineMs;
    while (Date.now() < deadline) {
      const polled = await this.pollVideoTask(providerTaskId);
      if (polled.status === "completed" && polled.media) return polled.media;
      if (polled.status === "failed") {
        throw new ComfyUiError(polled.error ?? "ComfyUI video failed", "EXECUTION_FAILED");
      }
      if (polled.status === "cancelled") {
        throw new ComfyUiError("ComfyUI video task cancelled", "EXECUTION_FAILED");
      }
      await sleep(this.pollIntervalMs);
    }
    throw new ComfyUiError(`ComfyUI video timed out (${providerTaskId})`, "TIMEOUT");
  }
}
