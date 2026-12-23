import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import Image from "next/image";

type Props = {
  name: string;
  description: string | null;
  photoUrl: string | null;
  photoAlt: string;
  noPhotoLabel: string;
  chips: string[];
  priceLabel: string | null;
  priceCaption: string;
  minStayLabel: string;
  bookHref: string;
  bookLabel: string;
  bookingEnabled: boolean;
  unavailableLabel: string;
};

export default function CampgroundSiteCard({
  name,
  description,
  photoUrl,
  photoAlt,
  noPhotoLabel,
  chips,
  priceLabel,
  priceCaption,
  minStayLabel,
  bookHref,
  bookLabel,
  bookingEnabled,
  unavailableLabel,
}: Props) {
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm">
      <div className="relative aspect-[16/10] bg-muted">
        {photoUrl ? (
          <Image
            src={photoUrl}
            alt={photoAlt}
            fill
            className="object-cover"
            sizes="(max-width: 768px) 100vw, (max-width: 1280px) 50vw, 33vw"
          />
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground">
            {noPhotoLabel}
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="space-y-1">
          <h3 className="text-base font-semibold leading-tight">{name}</h3>
          {description ? (
            <p className="line-clamp-2 text-sm text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {chips.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <li
                key={chip}
                className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
              >
                {chip}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-auto flex flex-col gap-3 border-t border-border pt-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            {priceLabel ? (
              <>
                <p className="text-base font-semibold">{priceLabel}</p>
                <p className="text-xs text-muted-foreground">{priceCaption}</p>
              </>
            ) : null}
            <p className="text-xs text-muted-foreground">{minStayLabel}</p>
          </div>
          {bookingEnabled ? (
            <Button asChild size="sm">
              <Link href={bookHref}>{bookLabel}</Link>
            </Button>
          ) : (
            <span
              className="text-xs text-muted-foreground"
              title={unavailableLabel}
            >
              {unavailableLabel}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
