import { LucideIcon } from "lucide-react";

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

type DashboardCardProps = {
  href: string;
  icon: LucideIcon;
  title: string;
  description: string;
};

export function DashboardCard({
  href,
  icon: Icon,
  title,
  description,
}: DashboardCardProps) {
  return (
    <Link
      href={href}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Card
        className={cn(
          "h-full border-border bg-card shadow-sm transition-colors duration-200",
          "hover:border-primary-border hover:bg-primary-soft/30",
        )}
      >
        <CardHeader className="flex flex-row items-center gap-4 pb-4">
          <div className="rounded-lg bg-primary-soft p-3 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
            <Icon className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <CardTitle className="text-xl transition-colors group-hover:text-primary">
              {title}
            </CardTitle>
            <CardDescription className="text-sm leading-relaxed">
              {description}
            </CardDescription>
          </div>
        </CardHeader>
      </Card>
    </Link>
  );
}
