import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Loading, PageHeader } from "@/components/ui";
import { hasLocale, type Locale } from "@/i18n/config";
import { getDictionary } from "@/i18n/server";
import { listProviderProfilesFromDb } from "@/lib/generation/capability-registry";
import { MUSE_PROMPT_GRAMMAR_LIBRARY } from "@/lib/generation/muse-prompt-intelligence";
import { listGenerationPacketsFromDb } from "@/lib/generation/prompt-compiler";
import { listGenerationJobsFromDb } from "@/lib/generation/reliability-engine";
import {
  BUILTIN_COMFYUI_WORKFLOW_TEMPLATES,
  COMFYUI_MODEL_LICENSE_CATALOG,
} from "@/lib/providers/comfyui-adapter";
import { ProvidersWorkbench } from "./providers-workbench";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.promptProviders };
}

async function ProvidersStudioContent({ lang }: { lang: Locale }) {
  await connection();
  const [profiles, packets, jobs] = await Promise.all([
    listProviderProfilesFromDb(),
    listGenerationPacketsFromDb(30),
    listGenerationJobsFromDb(30),
  ]);

  return (
    <ProvidersWorkbench
      lang={lang}
      initialProfiles={profiles}
      grammars={MUSE_PROMPT_GRAMMAR_LIBRARY}
      initialPackets={packets}
      initialJobs={jobs}
      initialComfyTemplates={BUILTIN_COMFYUI_WORKFLOW_TEMPLATES}
      comfyModelLicenses={COMFYUI_MODEL_LICENSE_CATALOG}
    />
  );
}

export default async function ProvidersPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const [{ lang: rawLang }, dict] = await Promise.all([params, getDictionary()]);
  const lang: Locale = hasLocale(rawLang) ? rawLang : "en";

  return (
    <>
      <PageHeader
        eyebrow={dict.promptProviders.eyebrow}
        title={
          <>
            {dict.promptProviders.title.pre}
            <span className="text-gold">{dict.promptProviders.title.accent}</span>
            {dict.promptProviders.title.post}
          </>
        }
        description={dict.promptProviders.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <ProvidersStudioContent lang={lang} />
      </Suspense>
    </>
  );
}
