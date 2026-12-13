import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { getAllTaxonomyOptionsByAxis, getReferenceAnalysis } from "@/lib/video-intelligence";
import { AnalysisWorkbenchClient } from "./analysis-workbench";

export default function ReferenceAnalysisDetailPage(props: PageProps<"/[lang]/intelligence/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <AnalysisDetailContent params={props.params} />
    </Suspense>
  );
}

async function AnalysisDetailContent({
  params,
}: {
  params: PageProps<"/[lang]/intelligence/[id]">["params"];
}) {
  const { id } = await params;
  const record = await getReferenceAnalysis(id);
  if (!record) notFound();

  return (
    <AnalysisWorkbenchClient
      key={record.id}
      initial={record}
      taxonomyOptions={getAllTaxonomyOptionsByAxis()}
    />
  );
}
