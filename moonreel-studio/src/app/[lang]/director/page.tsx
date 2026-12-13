import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/ui";
import { getDictionary } from "@/i18n/server";
import {
  listConsistencyAssets,
  listDirectorSessions,
  listStickmanStyles,
} from "@/lib/director";
import { listGenreTaxonomyTree, searchDnaTemplates } from "@/lib/video-dna/crud";
import { DirectorHubClient } from "./director-hub";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.directorStudio };
}

export default async function DirectorStudioPage() {
  const t = await getDictionary();
  return (
    <>
      <PageHeader
        eyebrow={t.directorStudio.eyebrow}
        title={
          <>
            {t.directorStudio.title.pre}
            <span className="text-gold">{t.directorStudio.title.accent}</span>
            {t.directorStudio.title.post}
          </>
        }
        description={t.directorStudio.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <DirectorHubContent />
      </Suspense>
    </>
  );
}

async function DirectorHubContent() {
  await connection();
  const [sessions, stickmanStyles, assets, genres, dnaTemplates] = await Promise.all([
    listDirectorSessions(),
    listStickmanStyles(),
    listConsistencyAssets(),
    listGenreTaxonomyTree(),
    searchDnaTemplates(),
  ]);

  return (
    <DirectorHubClient
      initialSessions={sessions}
      initialStickmanStyles={stickmanStyles}
      initialAssets={assets}
      genres={genres.map((g) => ({ slug: g.slug, labelEn: g.labelEn, labelVi: g.labelVi }))}
      dnaTemplates={dnaTemplates.map((d) => ({
        id: d.id,
        name: d.name,
        genreSlug: d.genreSlug,
        lifecycleStatus: d.lifecycleStatus,
      }))}
    />
  );
}
