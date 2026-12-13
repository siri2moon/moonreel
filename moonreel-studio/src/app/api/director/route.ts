import { NextResponse } from "next/server";
import {
  LockedScriptMutationError,
  composeHybridStickmanStyle,
  createDirectorProductionSession,
  getStickmanStyleByIdOrSlug,
  listConsistencyAssets,
  listDirectorSessions,
  listStickmanStyles,
  registerOrUpdateConsistencyAsset,
  saveVersionedCustomStickmanStyle,
} from "@/lib/director";

export async function GET() {
  const [sessions, stickmanStyles, assets] = await Promise.all([
    listDirectorSessions(),
    listStickmanStyles(),
    listConsistencyAssets(),
  ]);
  return NextResponse.json({
    sessions,
    stickmanStyles,
    stickmanStyleCount: stickmanStyles.length,
    assets,
  });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? "create_session");

    if (action === "save_stickman_style") {
      if (body.hybridPrimaryId && body.hybridSecondaryId) {
        const primary = await getStickmanStyleByIdOrSlug(String(body.hybridPrimaryId));
        const secondary = await getStickmanStyleByIdOrSlug(String(body.hybridSecondaryId));
        const composed = composeHybridStickmanStyle(
          primary,
          secondary,
          typeof body.blendRatio === "number" ? body.blendRatio : 0.6,
          {
            nameEn: typeof body.nameEn === "string" ? body.nameEn : undefined,
            nameVi: typeof body.nameVi === "string" ? body.nameVi : undefined,
          },
        );
        const saved = await saveVersionedCustomStickmanStyle(composed);
        return NextResponse.json({ style: saved }, { status: 201 });
      }

      const base = await getStickmanStyleByIdOrSlug(String(body.baseStyleId ?? "B1"));
      const saved = await saveVersionedCustomStickmanStyle({
        ...base,
        styleId: String(body.styleId ?? `CUSTOM-${Date.now().toString().slice(-4)}`),
        slug: typeof body.slug === "string" ? body.slug : `${base.slug}-custom`,
        nameEn: String(body.nameEn ?? `${base.nameEn} (Custom)`),
        nameVi: String(body.nameVi ?? `${base.nameVi} (Tùy chỉnh)`),
        characterGeometry: String(body.characterGeometry ?? base.characterGeometry),
        environmentTreatment: String(body.environmentTreatment ?? base.environmentTreatment),
      });
      return NextResponse.json({ style: saved }, { status: 201 });
    }

    if (action === "register_asset") {
      const asset = await registerOrUpdateConsistencyAsset({
        canonicalTag: typeof body.canonicalTag === "string" ? body.canonicalTag : undefined,
        assetType:
          body.assetType === "ENVIRONMENT" || body.assetType === "PROP" ? body.assetType : "CHARACTER",
        name: String(body.name ?? "Unnamed Entity"),
        canonicalDescription: String(body.canonicalDescription ?? "Canonical visual identity descriptor."),
        approvedVisualAttributes: Array.isArray(body.approvedVisualAttributes)
          ? body.approvedVisualAttributes.map(String)
          : undefined,
        allowedVariationRules: Array.isArray(body.allowedVariationRules)
          ? body.allowedVariationRules.map(String)
          : undefined,
        forbiddenVariationRules: Array.isArray(body.forbiddenVariationRules)
          ? body.forbiddenVariationRules.map(String)
          : undefined,
        lockedAspectRatio: body.lockedAspectRatio === "16:9" ? "16:9" : "9:16",
        generateReferenceSheets: Boolean(body.generateReferenceSheets ?? true),
        changeReason: typeof body.changeReason === "string" ? body.changeReason : undefined,
      });
      return NextResponse.json({ asset }, { status: 201 });
    }

    const session = await createDirectorProductionSession({
      title: typeof body.title === "string" ? body.title : undefined,
      creativeBriefOrScript: String(body.creativeBriefOrScript ?? ""),
      genreSlug: typeof body.genreSlug === "string" ? body.genreSlug : undefined,
      nicheId: typeof body.nicheId === "string" && body.nicheId ? body.nicheId : null,
      dnaTemplateId:
        typeof body.dnaTemplateId === "string" && body.dnaTemplateId ? body.dnaTemplateId : null,
      productionMode: body.productionMode as never,
      styleEngine: body.styleEngine as never,
      selectedStickmanStyleId:
        typeof body.selectedStickmanStyleId === "string" ? body.selectedStickmanStyleId : null,
      providerId: typeof body.providerId === "string" ? body.providerId : "muse2api",
      aspectRatio: body.aspectRatio === "16:9" ? "16:9" : "9:16",
      language: typeof body.language === "string" ? body.language : "vi",
      lockScript: Boolean(body.lockScript),
      audioCueTimestamps: Array.isArray(body.audioCueTimestamps)
        ? (body.audioCueTimestamps as never)
        : undefined,
    });

    return NextResponse.json({ session }, { status: 201 });
  } catch (err) {
    const status = err instanceof LockedScriptMutationError ? 409 : 400;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Director API request failed" },
      { status },
    );
  }
}
