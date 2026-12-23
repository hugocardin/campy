import { Alert, AlertDescription } from "@/components/ui/alert";
import { getTranslations } from "next-intl/server";

type LegalSection = {
  id: string;
  titleKey: string;
  bodyKey: string;
};

type LegalDocumentPageProps = {
  namespace: "legal.terms" | "legal.privacy" | "legal.cancellation";
  documentId: string;
  sections: readonly LegalSection[];
};

export default async function LegalDocumentPage({
  namespace,
  documentId,
  sections,
}: LegalDocumentPageProps) {
  const t = await getTranslations(namespace);
  const tDraft = await getTranslations("legal.draftBanner");

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
      <article id={documentId} className="space-y-6 scroll-mt-6">
        <header className="space-y-3">
          <h1 className="text-3xl font-bold tracking-tight md:text-4xl">
            {t("title")}
          </h1>
          <p className="text-muted-foreground">{t("intro")}</p>
        </header>

        <Alert className="border-warning/40 bg-warning/10">
          <p className="mb-1 font-medium tracking-tight">{tDraft("title")}</p>
          <AlertDescription>{tDraft("body")}</AlertDescription>
        </Alert>

        <div className="space-y-8">
          {sections.map((section) => (
            <section
              key={section.id}
              id={section.id}
              className="scroll-mt-6 space-y-2"
            >
              <h2 className="text-xl font-semibold tracking-tight">
                {t(section.titleKey)}
              </h2>
              <p className="leading-relaxed text-muted-foreground">
                {t(section.bodyKey)}
              </p>
            </section>
          ))}
        </div>
      </article>
    </div>
  );
}
