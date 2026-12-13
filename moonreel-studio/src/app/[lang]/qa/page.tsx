import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { Loading, PageHeader } from "@/components/ui";
import { hasLocale, type Locale } from "@/i18n/config";
import { getDictionary } from "@/i18n/server";
import { listGenreFidelityEvaluationsFromDb } from "@/lib/qa/genre-fidelity";
import { listProjectInspectionsFromDb } from "@/lib/qa/project-qa";
import { listShotInspectionsFromDb } from "@/lib/qa/shot-qa";
import { listTargetedCorrectionPlansFromDb } from "@/lib/qa/targeted-correction";
import { QaReleaseWorkbench } from "./qa-release-workbench";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: t.nav.qaRelease };
}

async function QaReleaseContent({ lang }: { lang: Locale }) {
  await connection();
  const [evaluations, projectInspections, shotInspections, corrections] = await Promise.all([
    listGenreFidelityEvaluationsFromDb(15),
    listProjectInspectionsFromDb(15),
    listShotInspectionsFromDb(25),
    listTargetedCorrectionPlansFromDb(15),
  ]);

  return (
    <QaReleaseWorkbench
      lang={lang}
      initialEvaluations={evaluations}
      initialProjectInspections={projectInspections}
      initialShotInspections={shotInspections}
      initialCorrections={corrections}
    />
  );
}

export default async function QaReleasePage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const [{ lang: rawLang }, dict] = await Promise.all([params, getDictionary()]);
  const lang: Locale = hasLocale(rawLang) ? rawLang : "en";

  return (
    <>
      <PageHeader
        eyebrow={dict.qaRelease.eyebrow}
        title={
          <>
            {dict.qaRelease.title.pre}
            <span className="text-gold">{dict.qaRelease.title.accent}</span>
            {dict.qaRelease.title.post}
          </>
        }
        description={dict.qaRelease.subtitle}
      />
      <Suspense fallback={<Loading />}>
        <QaReleaseContent lang={lang} />
      </Suspense>
    </>
  );
}
