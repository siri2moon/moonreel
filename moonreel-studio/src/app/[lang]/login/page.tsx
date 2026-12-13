import type { Metadata } from "next";
import { PageHeader } from "@/components/ui";
import { getDictionary } from "@/i18n/server";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getDictionary()).login.metaTitle };
}

// Shown by the proxy when MOONREEL_OWNER_TOKEN is set and the request has no valid session.
export default async function LoginPage() {
  const t = await getDictionary();
  return (
    <>
      <PageHeader eyebrow={t.login.eyebrow} title={t.login.title} description={t.login.description} />
      <LoginForm />
    </>
  );
}
