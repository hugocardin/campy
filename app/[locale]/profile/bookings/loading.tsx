import RouteLoading from "@/components/status/RouteLoading";

export default function BookingsLoading() {
  return (
    <RouteLoading labelKey="loadingBookings" variant="list" showNavSkeleton />
  );
}
