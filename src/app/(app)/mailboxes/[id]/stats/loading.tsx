import { Skeleton, SkeletonPage, SkeletonStats } from "@/components/skeleton";

/** Statistics tab: range picker, tiles, chart. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-5">
      <Skeleton className="h-9 w-72 justify-self-end" />
      <SkeletonStats />
    </SkeletonPage>
  );
}
