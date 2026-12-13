import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/ui";
import { getDictionary } from "@/i18n/server";
import {
  listExistingMoonReelVideos,
  listMultiReferenceStudies,
  listReferenceAnalyses,
  listSavedVideoDna,
} from "@/lib/video-intelligence";
import { IntelligenceHubClient } from "./intelligence-hub";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.intelligence };
}

export default async function VideoIntelligencePage() {
  const t = await getDictionary();
  return (
    <>
      <PageHeader
        eyebrow={t.intelligence.eyebrow}
        title={
          <>
            {t.intelligence.title.pre}
            <span className="text-gold">{t.intelligence.title.accent}</span>
            {t.intelligence.title.post}
          </>
        }
        description={t.intelligence.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <IntelligenceContent />
      </Suspense>
    </>
  );
}

async function IntelligenceContent() {
  const [analyses, studies, dnaLibrary, moonreelVideos] = await Promise.all([
    listReferenceAnalyses(),
    listMultiReferenceStudies(),
    listSavedVideoDna(),
    listExistingMoonReelVideos(),
  ]);

  return (
    <IntelligenceHubClient
      initialAnalyses={analyses}
      initialStudies={studies}
      initialDna={dnaLibrary}
      moonreelVideos={moonreelVideos}
    />
  );
}
