import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** The pipeline: filter pills and one column per stage. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-4">
      <div className="flex gap-2">
        <Skeleton className="h-7 w-44" />
      </div>
      <div className="-mx-4 flex gap-3 overflow-hidden px-4 md:mx-0 md:px-0">
        {[3, 2, 2, 1, 1, 1].map((cards, i) => (
          <div key={i} className="grid w-72 shrink-0 content-start gap-3 py-1">
            <Skeleton className="h-4 w-24" />
            {Array.from({ length: cards }, (_, c) => (
              <Skeleton key={c} className="h-24" />
            ))}
          </div>
        ))}
      </div>
    </SkeletonPage>
  );
}
