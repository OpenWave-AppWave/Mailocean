import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Below the contacts title and tabs: filters, then the table. */
export default function Loading() {
  return (
    <SkeletonPage className="gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-9 w-36" />
        <Skeleton className="h-9 w-36" />
      </div>
      <SkeletonTable rows={8} cols={5} />
    </SkeletonPage>
  );
}
