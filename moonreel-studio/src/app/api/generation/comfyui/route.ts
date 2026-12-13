import { NextResponse } from "next/server";
import { db } from "@/db";
import { comfyuiWorkflows } from "@/db/schema-generation";
import {
  BUILTIN_COMFYUI_WORKFLOW_TEMPLATES,
  COMFYUI_MODEL_LICENSE_CATALOG,
  ComfyUiExternalProvider,
  DEFAULT_ALLOWED_COMFYUI_NODES,
  exportComfyWorkflowJson,
  validateAndImportComfyWorkflowJson,
} from "@/lib/providers/comfyui-adapter";

export async function GET() {
  return NextResponse.json({
    ok: true,
    allowlistedNodes: [...DEFAULT_ALLOWED_COMFYUI_NODES],
    builtinTemplates: BUILTIN_COMFYUI_WORKFLOW_TEMPLATES,
    modelLicenses: COMFYUI_MODEL_LICENSE_CATALOG,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "test_connection") {
      const baseUrl = String(body.baseUrl || process.env.COMFYUI_BASE_URL || "http://127.0.0.1:8188");
      const apiToken = body.apiToken ? String(body.apiToken) : undefined;
      const adapter = new ComfyUiExternalProvider({ baseUrl, apiToken });
      const discovery = await adapter.discoverServerCapabilities();
      return NextResponse.json({ ok: true, discovery });
    }

    if (action === "import_workflow") {
      const template = validateAndImportComfyWorkflowJson(
        String(body.workflowJson ?? ""),
        {
          templateSlug: String(body.templateSlug || `comfy-custom-${Date.now().toString(36)}`),
          name: String(body.name || "Imported Allowlisted ComfyUI Workflow"),
          packetKind: body.packetKind === "VIDEO" ? "VIDEO" : "KEYFRAME",
          description: body.description ? String(body.description) : undefined,
        },
      );

      await db
        .insert(comfyuiWorkflows)
        .values({
          templateSlug: template.templateSlug,
          name: template.name,
          packetKind: template.packetKind,
          allowlistValidated: true,
          workflowPayload: template,
        })
        .onConflictDoUpdate({
          target: comfyuiWorkflows.templateSlug,
          set: {
            name: template.name,
            packetKind: template.packetKind,
            workflowPayload: template,
            updatedAt: new Date(),
          },
        });

      return NextResponse.json({ ok: true, template });
    }

    if (action === "export_workflow") {
      const slug = String(body.templateSlug ?? "comfy-core-t2i-keyframe-v1");
      const found = BUILTIN_COMFYUI_WORKFLOW_TEMPLATES.find((t) => t.templateSlug === slug);
      if (!found) {
        return NextResponse.json({ ok: false, error: `Template '${slug}' not found` }, { status: 404 });
      }
      return NextResponse.json({
        ok: true,
        templateSlug: found.templateSlug,
        exportedJson: exportComfyWorkflowJson(found),
      });
    }

    return NextResponse.json({ ok: false, error: `Unknown ComfyUI action '${action}'` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
