import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { MessageSquare } from "lucide-react";

type Props = {
  href: string;
  label: string;
  signedIn: boolean;
  signInHref: string;
};

export default function MessageParkButton({
  href,
  label,
  signedIn,
  signInHref,
}: Props) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link href={signedIn ? href : signInHref}>
        <MessageSquare className="h-4 w-4" aria-hidden />
        {label}
      </Link>
    </Button>
  );
}
