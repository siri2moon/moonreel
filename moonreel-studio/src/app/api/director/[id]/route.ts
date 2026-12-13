import { enforceApiRouteSecurity } from "@/lib/security";
import { NextResponse } from "next/server";
import {
  LockedScriptMutationError,
  approveDirectorProductionAndSync,
  getDirectorSession,
  listConsistencyAssets,
  listStickmanStyles,
  regenerateSingleDirectorShot,
  updateDirectorSessionScript,
  updateDirectorSessionSettings,
} from "@/lib/director";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const gate = await enforceApiRouteSecurity(req, { permission: "project:read", tier: "api", targetResource: "/api/director/[id]" });
  if (gate.errorResponse) return gate.errorResponse;
  const { id } = await context.params;
  const session = await getDirectorSession(id);
  if (!session) {
    return NextResponse.json({ error: "Director session not found" }, { status: 404 });
  }
  const [allAssets, stickmanStyles] = await Promise.all([
    listConsistencyAssets(),
    listStickmanStyles(),
  ]);
  const assets = allAssets.filter((a) => session.assetIds.includes(a.id));
  return NextResponse.json({ session, assets, stickmanStyles });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const perm = action === "approve_production" ? "director:approve" : action === "regenerate_shot" ? "generation:execute" : "project:write";
    const gate = await enforceApiRouteSecurity(req, {
      permission: perm,
      tier: perm === "generation:execute" ? "generation" : "api",
      targetResource: `/api/director/${id}:${action}`,
    });
    if (gate.errorResponse) return gate.errorResponse;

    if (action === "update_script") {
      const updated = await updateDirectorSessionScript({
        sessionId: id,
        newScriptText: String(body.newScriptText ?? ""),
        unlockAuthorization: Boolean(body.unlockAuthorization),
      });
      return NextResponse.json({ session: updated });
    }

    if (action === "update_settings") {
      const updated = await updateDirectorSessionSettings({
        sessionId: id,
        cameraSettings: (body.cameraSettings as never) ?? undefined,
        motionSettings: (body.motionSettings as never) ?? undefined,
        audioSettings: (body.audioSettings as never) ?? undefined,
      });
      return NextResponse.json({ session: updated });
    }

    if (action === "regenerate_shot") {
      const updated = await regenerateSingleDirectorShot({
        sessionId: id,
        shotId: String(body.shotId ?? ""),
        overrideActionSummary:
          typeof body.overrideActionSummary === "string" ? body.overrideActionSummary : undefined,
        overrideCameraMove:
          typeof body.overrideCameraMove === "string" ? body.overrideCameraMove : undefined,
        overrideFraming: (body.overrideFraming as never) ?? undefined,
        overrideDurationSec:
          typeof body.overrideDurationSec === "number" ? body.overrideDurationSec : undefined,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      });
      return NextResponse.json({ session: updated });
    }

    if (action === "approve_production") {
      const updated = await approveDirectorProductionAndSync({
        sessionId: id,
        stageToApprove: (body.stageToApprove as never) ?? "ALL_GATES",
        approvedBy: typeof body.approvedBy === "string" ? body.approvedBy : "studio-owner",
        note: typeof body.note === "string" ? body.note : undefined,
        renderMasterPreviewMp4: body.renderMasterPreviewMp4 !== false,
        syncToMoonReelProject: body.syncToMoonReelProject !== false,
      });
      return NextResponse.json({ session: updated });
    }

    return NextResponse.json({ error: `Unknown director action '${action}'` }, { status: 400 });
  } catch (err) {
    const status = err instanceof LockedScriptMutationError ? 409 : 400;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Director session action failed" },
      { status },
    );
  }
}
