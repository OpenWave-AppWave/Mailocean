import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Below the campaigns title and tabs: the new-campaign form and the list. */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-5xl gap-4">
      <Skeleton className="h-28 rounded-lg" />
      <SkeletonTable cols={7} />
    </SkeletonPage>
  );
}
