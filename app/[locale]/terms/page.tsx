import LegalDocumentPage from "@/components/legal/LegalDocumentPage";
import { LEGAL_DOCUMENT_IDS, TERMS_SECTION_KEYS } from "@/lib/legal-documents";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";

const PAGE_NAMESPACE = "legal.terms" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.terms());

export default function TermsPage() {
  return (
    <LegalDocumentPage
      namespace={PAGE_NAMESPACE}
      documentId={LEGAL_DOCUMENT_IDS.terms}
      sections={TERMS_SECTION_KEYS.map((key) => ({
        id: `terms-${key}`,
        titleKey: `sections.${key}.title`,
        bodyKey: `sections.${key}.body`,
      }))}
    />
  );
}
