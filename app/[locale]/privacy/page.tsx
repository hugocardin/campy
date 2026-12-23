import LegalDocumentPage from "@/components/legal/LegalDocumentPage";
import {
  LEGAL_DOCUMENT_IDS,
  PRIVACY_SECTION_KEYS,
} from "@/lib/legal-documents";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";

const PAGE_NAMESPACE = "legal.privacy" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.privacy());

export default function PrivacyPage() {
  return (
    <LegalDocumentPage
      namespace={PAGE_NAMESPACE}
      documentId={LEGAL_DOCUMENT_IDS.privacy}
      sections={PRIVACY_SECTION_KEYS.map((key) => ({
        id: `privacy-${key}`,
        titleKey: `sections.${key}.title`,
        bodyKey: `sections.${key}.body`,
      }))}
    />
  );
}
