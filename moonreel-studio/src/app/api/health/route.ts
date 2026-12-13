import { getProvider } from "@/lib/providers";
import { redactSecretsFromText } from "@/lib/security";

export async function GET() {
  try {
    const muse = await getProvider().health();
    return Response.json(
      { ok: muse.status === "ready", muse: { status: muse.status } },
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: redactSecretsFromText(err instanceof Error ? err.message : String(err)),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }
}
