import { Skeleton, SkeletonPage, SkeletonTable } from "@/components/skeleton";

/** Mailboxes: title with actions, then the table. */
export default function Loading() {
  return (
    <SkeletonPage>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-9 w-36" />
      </div>
      <SkeletonTable rows={5} cols={5} />
    </SkeletonPage>
  );
}
