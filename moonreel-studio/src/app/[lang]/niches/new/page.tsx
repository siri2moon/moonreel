import type { Metadata } from "next";
import { Suspense } from "react";
import { getCastOptions } from "@/lib/views";
import { Loading, PageHeader } from "@/components/ui";
import { getDictionary } from "@/i18n/server";
import { listStylePresets, searchDnaTemplates } from "@/lib/video-dna/crud";
import { NicheForm } from "../niche-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).niches.newMetaTitle };
}

export default async function NewNichePage() {
  const t = await getDictionary();
  return (
    <>
      <PageHeader
        eyebrow={t.niches.eyebrow}
        title={t.niches.newTitle}
        description={t.niches.newDescription}
      />
      <Suspense fallback={<Loading />}>
        <NewNiche />
      </Suspense>
    </>
  );
}

async function NewNiche() {
  const [chars, dnaTemplates, stylePresets] = await Promise.all([
    getCastOptions(),
    searchDnaTemplates(),
    listStylePresets(),
  ]);
  return (
    <NicheForm
      characters={chars}
      defaultCastIds={[]}
      dnaTemplates={dnaTemplates}
      stylePresets={stylePresets}
    />
  );
}
