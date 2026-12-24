import RouteLoading from "@/components/status/RouteLoading";

export default function BookmarksLoading() {
  return (
    <RouteLoading
      labelKey="loadingBookmarks"
      variant="list"
      showNavSkeleton
    />
  );
}
