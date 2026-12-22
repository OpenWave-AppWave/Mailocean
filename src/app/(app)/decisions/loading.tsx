import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Below the title: the waiting proposals. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-6">
      <Skeleton className="h-8 w-48" />
      <div className="surface-panel grid gap-6 p-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-8 w-40" />
          </div>
        ))}
      </div>
    </SkeletonPage>
  );
}
