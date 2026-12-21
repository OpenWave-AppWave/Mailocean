import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Below the prospects tabs and consent note: the search form and results. */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-work gap-4">
      <Skeleton className="h-48" />
      <Skeleton className="h-64" />
    </SkeletonPage>
  );
}
