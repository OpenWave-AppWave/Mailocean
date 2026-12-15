import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Tasks grouped by due date. */
export default function Loading() {
  return (
    <SkeletonPage className="max-w-3xl gap-4">
      {[3, 2].map((rows, i) => (
        <div key={i} className="glass-dense grid gap-2 rounded-lg p-5">
          <Skeleton className="h-4 w-28" />
          {Array.from({ length: rows }, (_, r) => (
            <Skeleton key={r} className="h-9" />
          ))}
        </div>
      ))}
    </SkeletonPage>
  );
}
