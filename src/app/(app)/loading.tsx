import { Skeleton, SkeletonPage, SkeletonStats } from "@/components/skeleton";

/** Shown while a signed-in page loads (the dashboard and any page without its own skeleton). */
export default function Loading() {
  return (
    <SkeletonPage>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-9 w-72" />
      </div>
      <SkeletonStats />
    </SkeletonPage>
  );
}
