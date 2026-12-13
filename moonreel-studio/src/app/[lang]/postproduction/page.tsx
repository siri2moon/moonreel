import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Loading, PageHeader } from "@/components/ui";
import { hasLocale, type Locale } from "@/i18n/config";
import { getDictionary } from "@/i18n/server";
import { listAudioFirstPlansFromDb } from "@/lib/postproduction/audio-engine";
import { listBatchCampaignsFromDb } from "@/lib/postproduction/batch-engine";
import { listShortCandidatesFromDb } from "@/lib/postproduction/shorts-engine";
import { listStockAttributionsFromDb } from "@/lib/postproduction/stock-media-adapter";
import { listUnifiedRenderJobsFromDb } from "@/lib/postproduction/unified-renderer";
import { PostProductionDashboard } from "./postproduction-dashboard";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.postProduction };
}

async function PostProductionContent({ lang }: { lang: Locale }) {
  await connection();
  const [renderRows, audioFirstPlans, stockAttributions, batches, shortCandidates] =
    await Promise.all([
      listUnifiedRenderJobsFromDb(15),
      listAudioFirstPlansFromDb(15),
      listStockAttributionsFromDb(20),
      listBatchCampaignsFromDb(15),
      listShortCandidatesFromDb(20),
    ]);

  const initialRenders = renderRows.map((r) => ({
    id: r.id,
    title: r.title,
    aspectRatio: r.aspectRatio,
    qualityProfile: r.qualityProfile,
    status: r.status,
    outputVideoKey: r.outputVideoKey,
    outputSrtKey: r.outputSrtKey,
    outputThumbnailKey: r.outputThumbnailKey,
    chapters: r.chaptersPayload,
    resourceReport: r.resourceReport,
  }));

  return (
    <PostProductionDashboard
      lang={lang}
      initialRenders={initialRenders}
      initialAudioFirstPlans={audioFirstPlans}
      initialStockAttributions={stockAttributions}
      initialBatches={batches}
      initialShortCandidates={shortCandidates}
    />
  );
}

export default async function PostProductionPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const [{ lang: rawLang }, dict] = await Promise.all([params, getDictionary()]);
  const lang: Locale = hasLocale(rawLang) ? rawLang : "en";

  return (
    <>
      <PageHeader
        eyebrow={dict.postProduction.eyebrow}
        title={
          <>
            {dict.postProduction.title.pre}
            <span className="text-gold">{dict.postProduction.title.accent}</span>
            {dict.postProduction.title.post}
          </>
        }
        description={dict.postProduction.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <PostProductionContent lang={lang} />
      </Suspense>
    </>
  );
}
