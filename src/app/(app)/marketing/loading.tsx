import { SkeletonPage, SkeletonTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <SkeletonPage className="max-w-work gap-6">
      <SkeletonTable cols={3} />
    </SkeletonPage>
  );
}
