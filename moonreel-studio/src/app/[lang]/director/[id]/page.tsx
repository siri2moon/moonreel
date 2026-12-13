import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import {
  getDirectorSession,
  listConsistencyAssets,
  listStickmanStyles,
} from "@/lib/director";
import { DirectorStudioWorkbenchClient } from "./director-studio-workbench";

export default function DirectorSessionDetailPage(
  props: PageProps<"/[lang]/director/[id]">,
) {
  return (
    <Suspense fallback={<Loading />}>
      <DirectorSessionDetailContent params={props.params} />
    </Suspense>
  );
}

async function DirectorSessionDetailContent({
  params,
}: {
  params: PageProps<"/[lang]/director/[id]">["params"];
}) {
  const { id } = await params;
  const session = await getDirectorSession(id);
  if (!session) notFound();

  const [allAssets, stickmanStyles] = await Promise.all([
    listConsistencyAssets(),
    listStickmanStyles(),
  ]);
  const sessionAssets = allAssets.filter((a) => session.assetIds.includes(a.id));

  return (
    <DirectorStudioWorkbenchClient
      key={session.id}
      initialSession={session}
      initialAssets={sessionAssets}
      stickmanStyles={stickmanStyles}
    />
  );
}
