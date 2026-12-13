import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { getDnaTemplateDetail } from "@/lib/video-dna/crud";
import { listProductionRunsForTemplate } from "@/lib/video-dna/production-reuse";
import { DnaTemplateWorkbenchClient } from "./dna-template-workbench";

export default function DnaTemplateDetailPage(props: PageProps<"/[lang]/dna/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <DnaDetailContent params={props.params} />
    </Suspense>
  );
}

async function DnaDetailContent({
  params,
}: {
  params: PageProps<"/[lang]/dna/[id]">["params"];
}) {
  const { id } = await params;
  const [detail, runs] = await Promise.all([
    getDnaTemplateDetail(id),
    listProductionRunsForTemplate(id),
  ]);
  if (!detail) notFound();

  return <DnaTemplateWorkbenchClient key={detail.template.id} initialDetail={detail} initialRuns={runs} />;
}
