import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type StayLine = {
  label: string;
  value: string;
};

type Props = {
  title: string;
  lines: StayLine[];
  emptyStay: string;
  startingLabel: string | null;
  startingValue: string | null;
  noPriceLabel: string;
  ctaLabel: string;
  ctaHref: string;
};

/**
 * Sticky desktop stay summary. Party / pet values are read-only URL context;
 * child-age (#162) and pet-fee (#165) inputs stay on search and checkout.
 */
export default function CampgroundStayPanel({
  title,
  lines,
  emptyStay,
  startingLabel,
  startingValue,
  noPriceLabel,
  ctaLabel,
  ctaHref,
}: Props) {
  return (
    <Card className="border-border shadow-sm" data-slot="stay-book-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {lines.length > 0 ? (
          <dl className="space-y-2">
            {lines.map((line) => (
              <div key={line.label} className="flex items-start justify-between gap-3">
                <dt className="text-sm text-muted-foreground">{line.label}</dt>
                <dd className="text-right text-sm font-medium">{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">{emptyStay}</p>
        )}

        {/* Insertion points for #162 child ages and #165 pet fees — display only. */}
        <div data-slot="child-ages" className="hidden" />
        <div data-slot="pet-fees" className="hidden" />

        <div className="border-t border-border pt-4">
          {startingValue && startingLabel ? (
            <p className="text-sm text-muted-foreground">{startingLabel}</p>
          ) : null}
          <p className="text-xl font-semibold tracking-tight">
            {startingValue ?? noPriceLabel}
          </p>
        </div>

        <Button asChild className="w-full">
          <a href={ctaHref}>{ctaLabel}</a>
        </Button>
      </CardContent>
    </Card>
  );
}
