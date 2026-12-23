import LegalDocumentPage from "@/components/legal/LegalDocumentPage";
import {
  CANCELLATION_POLICY_SECTION_IDS,
  CANCELLATION_SECTION_KEYS,
  LEGAL_DOCUMENT_IDS,
} from "@/lib/legal-documents";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";

const PAGE_NAMESPACE = "legal.cancellation" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.cancellationPolicy());

/**
 * Draft Cancellation Policy. Checkout and F4 (#188) should link with
 * `routes.cancellationPolicy()` or `cancellationPolicyHref("refunds")`.
 */
export default function CancellationPolicyPage() {
  return (
    <LegalDocumentPage
      namespace={PAGE_NAMESPACE}
      documentId={LEGAL_DOCUMENT_IDS.cancellationPolicy}
      sections={CANCELLATION_SECTION_KEYS.map((key) => ({
        id: CANCELLATION_POLICY_SECTION_IDS[key],
        titleKey: `sections.${key}.title`,
        bodyKey: `sections.${key}.body`,
      }))}
    />
  );
}
