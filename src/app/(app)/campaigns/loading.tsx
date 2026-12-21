import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Below the campaigns title and tabs: the new-campaign form and the list. */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-work gap-10">
      <Skeleton className="h-28" />
      <SkeletonTable cols={7} />
    </SkeletonPage>
  );
}
