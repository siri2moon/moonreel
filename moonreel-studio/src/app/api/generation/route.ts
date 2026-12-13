import { enforceApiRouteSecurity } from "@/lib/security";
import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { comfyuiWorkflows } from "@/db/schema-generation";
import {
  getBuiltinProviderProfile,
  listProviderProfilesFromDb,
} from "@/lib/generation/capability-registry";
import { MUSE_PROMPT_GRAMMAR_LIBRARY } from "@/lib/generation/muse-prompt-intelligence";
import {
  approveGenerationPacket,
  compilePacketsForDirectorSession,
  compileShotGenerationPackets,
  editCompiledPacketBeforeApproval,
  listGenerationPacketsFromDb,
  saveCompiledPacketToDb,
} from "@/lib/generation/prompt-compiler";
import {
  cancelGenerationJobSafely,
  executeOrResumeGenerationJob,
  listGenerationJobsFromDb,
  regenerateShotJob,
  submitIdempotentGenerationJob,
} from "@/lib/generation/reliability-engine";
import {
  BUILTIN_COMFYUI_WORKFLOW_TEMPLATES,
  COMFYUI_MODEL_LICENSE_CATALOG,
} from "@/lib/providers/comfyui-adapter";

export async function GET(request: Request) {
  const gate = await enforceApiRouteSecurity(request, { permission: "project:read", tier: "api", targetResource: "/api/generation" });
  if (gate.errorResponse) return gate.errorResponse;
  const [profiles, packets, jobs] = await Promise.all([
    listProviderProfilesFromDb(),
    listGenerationPacketsFromDb(40),
    listGenerationJobsFromDb(40),
  ]);

  let customWorkflows: typeof BUILTIN_COMFYUI_WORKFLOW_TEMPLATES = [];
  try {
    const rows = await db
      .select()
      .from(comfyuiWorkflows)
      .orderBy(desc(comfyuiWorkflows.updatedAt));
    customWorkflows = rows.map((r) => r.workflowPayload);
  } catch {
    customWorkflows = [];
  }

  return NextResponse.json({
    ok: true,
    profiles,
    grammars: MUSE_PROMPT_GRAMMAR_LIBRARY,
    packets,
    jobs,
    comfyTemplates: [
      ...BUILTIN_COMFYUI_WORKFLOW_TEMPLATES,
      ...customWorkflows.filter(
        (cw) => !BUILTIN_COMFYUI_WORKFLOW_TEMPLATES.some((b) => b.templateSlug === cw.templateSlug),
      ),
    ],
    comfyModelLicenses: COMFYUI_MODEL_LICENSE_CATALOG,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const ownerOnlyActions = new Set(["approve_packet", "submit_job", "execute_job", "regenerate_shot", "cancel_job"]);
    const perm = ownerOnlyActions.has(action) ? "generation:execute" : "project:write";
    const gate = await enforceApiRouteSecurity(request, {
      permission: perm,
      tier: perm === "generation:execute" ? "generation" : "api",
      targetResource: `/api/generation:${action}`,
    });
    if (gate.errorResponse) return gate.errorResponse;

    if (action === "compile_shot") {
      const profile = getBuiltinProviderProfile(String(body.providerProfileId ?? "muse2api:muse-spark-v1.5"));
      const aspectRatio =
        body.aspectRatio === "16:9" || body.aspectRatio === "1:1" ? body.aspectRatio : "9:16";
      const durationSec = Math.max(2, Number(body.durationSec ?? 6));
      const shotId = String(body.shotId || `shot_${Date.now().toString(36)}`);
      const characterDesc = String(
        body.characterDesc ||
          "MINH, 29, short neat black hair, charcoal utility jacket over cream knit shirt, rectangular wire-frame glasses",
      );
      const characterTag = String(body.characterTag || "@char_minh");
      const envDesc = String(
        body.environmentDesc ||
          "Warm study desk overlooking misty street, brass desk lamp screen-left, open notebook on dark walnut surface",
      );
      const propDesc = String(body.propDesc || "Vintage brass compass resting beside leather notebook");

      const refKeys = Array.isArray(body.referenceAssetKeys)
        ? body.referenceAssetKeys.map(String).filter(Boolean)
        : [`references/${characterTag.replace("@", "")}_sheet.png`];

      const { keyframePacket, videoPacket } = await compileShotGenerationPackets({
        videoDna: {
          genreSlug: String(body.genreSlug || "mystery-storytelling"),
          mediumDescriptor: String(
            body.mediumDescriptor ||
              "Cinematic 35mm narrative film with motivated warm tungsten key lighting and crisp natural depth",
          ),
          fixedCanvasHex: body.fixedCanvasHex ? String(body.fixedCanvasHex) : null,
          tempoLockBpm: body.tempoLockBpm ? Number(body.tempoLockBpm) : null,
        },
        assetBible: {
          characters: [
            {
              assetTag: characterTag,
              canonicalDescription: characterDesc,
              referenceImageKey: refKeys[0] ?? null,
              forbiddenDrift: ["baseball cap", "beard", "neon hoodie"],
            },
          ],
          environments: [
            {
              assetTag: "@env_study_desk",
              canonicalDescription: envDesc,
              referenceImageKey: refKeys[1] ?? null,
              spatialAnchors: ["brass lamp screen-left", "window frame screen-right"],
            },
          ],
          props: [
            {
              assetTag: "@prop_brass_compass",
              canonicalDescription: propDesc,
              scaleRule: "palm-sized 6cm diameter relative to right hand",
            },
          ],
        },
        shotContract: {
          shotId,
          clipId: `${shotId}_clip01`,
          shotObjective: String(
            body.shotObjective || "Establish investigative discovery beat without phantom lip-sync",
          ),
          visualSummary: String(
            body.visualSummary ||
              "Minh leans toward the walnut desk, opens the brass compass lid with his right thumb, and glances toward the rain-streaked window",
          ),
          styleEngine: String(body.styleEngine || "CINEMATIC_ENGINE"),
          aspectRatio,
          durationSec,
          cameraMovement: String(body.cameraMovement || "slow dolly push-in, locked horizon"),
          primaryMotion: String(
            body.primaryMotion ||
              "Minh unlatches the brass compass lid with his right thumb (0-2.5s), needle settles north as lamplight glints off glass (2.5-4.5s), he raises gaze toward rain window and holds still (4.5-6.0s)",
          ),
          i2vStaticSubtraction: body.i2vStaticSubtraction !== false,
          requiresLastFrameLock: Boolean(body.requiresLastFrameLock),
          requiresDeterministicSeed: Boolean(body.requiresDeterministicSeed),
          requiresMotionReference: Boolean(body.requiresMotionReference),
          dialoguePolicy:
            body.dialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE"
              ? "SINGLE_LINE_NATIVE_DIALOGUE"
              : "STRICT_SILENT_FOR_POST_VO",
          spokenLine: body.spokenLine ? String(body.spokenLine) : null,
        },
        providerCapabilities: profile,
        projectOverrides: {
          strictAspectRatioLock: true,
          materializeCompositeSheetOnDisk: refKeys.length > 1,
        },
      });

      await saveCompiledPacketToDb(keyframePacket);
      await saveCompiledPacketToDb(videoPacket);

      return NextResponse.json({
        ok: true,
        keyframePacket,
        videoPacket,
      });
    }

    if (action === "compile_director_session") {
      const packets = await compilePacketsForDirectorSession({
        directorSessionId: String(body.directorSessionId),
        providerProfileId: body.providerProfileId ? String(body.providerProfileId) : undefined,
      });
      return NextResponse.json({ ok: true, packets });
    }

    if (action === "edit_packet") {
      const updated = await editCompiledPacketBeforeApproval({
        packetId: String(body.packetId),
        editedNormalizedPrompt: String(body.normalizedPrompt ?? ""),
        editedNegativeConstraints:
          body.negativeConstraints !== undefined ? String(body.negativeConstraints) : undefined,
        editedBy: String(body.editedBy ?? "owner"),
        editReason: String(body.editReason ?? "Manual Prompt Studio edit before approval"),
      });
      return NextResponse.json({ ok: true, ...updated });
    }

    if (action === "approve_packet") {
      const approved = await approveGenerationPacket({
        packetId: String(body.packetId),
        approvedBy: String(body.approvedBy ?? "owner"),
      });
      return NextResponse.json({ ok: true, packet: approved });
    }

    if (action === "submit_job") {
      const packetId = String(body.packetId);
      const executeImmediately = Boolean(body.executeImmediately);
      const result = await submitIdempotentGenerationJob({
        packetId,
        executeImmediately,
        explicitUserApprovedProviderSwitch: Boolean(body.explicitUserApprovedProviderSwitch),
        routingPolicy:
          body.routingPolicy && typeof body.routingPolicy === "object"
            ? (body.routingPolicy as Record<string, unknown>)
            : undefined,
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "resume_job") {
      const job = await executeOrResumeGenerationJob({
        jobId: String(body.jobId),
        explicitUserApprovedProviderSwitch: true,
      });
      return NextResponse.json({ ok: true, job });
    }

    if (action === "cancel_job") {
      const result = await cancelGenerationJobSafely({
        jobId: String(body.jobId),
      });
      return NextResponse.json({ ok: true, ...result });
    }

    if (action === "regenerate_shot") {
      const job = await regenerateShotJob({
        previousJobId: String(body.jobId),
        executeImmediately: Boolean(body.executeImmediately),
      });
      return NextResponse.json({ ok: true, job });
    }

    return NextResponse.json({ ok: false, error: `Unknown action '${action}'` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
