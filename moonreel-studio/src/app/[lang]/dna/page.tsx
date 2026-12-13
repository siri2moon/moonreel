import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/ui";
import { getDictionary } from "@/i18n/server";
import { listGenreTaxonomyTree, listStylePresets, searchDnaTemplates } from "@/lib/video-dna/crud";
import { listReferenceAnalyses } from "@/lib/video-intelligence/store";
import { DnaLibraryHubClient } from "./dna-library-hub";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.dnaLibrary };
}

export default async function VideoDnaLibraryPage() {
  const t = await getDictionary();
  return (
    <>
      <PageHeader
        eyebrow={t.dnaLibrary.eyebrow}
        title={
          <>
            {t.dnaLibrary.title.pre}
            <span className="text-gold">{t.dnaLibrary.title.accent}</span>
            {t.dnaLibrary.title.post}
          </>
        }
        description={t.dnaLibrary.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <DnaLibraryContent />
      </Suspense>
    </>
  );
}

async function DnaLibraryContent() {
  const [templates, genres, presets, analyses] = await Promise.all([
    searchDnaTemplates(),
    listGenreTaxonomyTree(),
    listStylePresets(),
    listReferenceAnalyses(),
  ]);

  return (
    <DnaLibraryHubClient
      initialTemplates={templates}
      genres={genres}
      presets={presets}
      readyAnalyses={analyses.filter((a) => a.status === "ready")}
    />
  );
}
