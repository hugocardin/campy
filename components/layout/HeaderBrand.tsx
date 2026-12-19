import { Link } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import Image from "next/image";

type HeaderBrandProps = {
  brand: string;
  logoAlt: string;
};

/** Compact brand mark + wordmark for the sticky top bar. */
export default function HeaderBrand({ brand, logoAlt }: HeaderBrandProps) {
  return (
    <Link
      href={routes.home()}
      className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-foreground">
        <Image
          src="/logo.png"
          alt=""
          width={20}
          height={20}
          className="h-5 w-5 object-contain"
          priority
        />
      </span>
      <span className="truncate text-sm font-semibold tracking-tight">
        {brand}
      </span>
      <span className="sr-only">{logoAlt}</span>
    </Link>
  );
}
