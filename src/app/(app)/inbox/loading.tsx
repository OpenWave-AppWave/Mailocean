import { Skeleton, SkeletonPage } from "@/components/skeleton";

/** Below the Replies title: filters, the message list and the reading pane. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-4">
      <div className="flex flex-wrap items-end gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-9 w-40" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="glass-dense grid gap-1 rounded-lg p-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex items-center gap-3 px-3 py-3">
              <Skeleton className="size-8 shrink-0 rounded-full" />
              <div className="grid flex-1 gap-1.5">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-5/6" />
              </div>
            </div>
          ))}
        </div>
        <Skeleton className="hidden h-96 rounded-lg lg:block" />
      </div>
    </SkeletonPage>
  );
}
