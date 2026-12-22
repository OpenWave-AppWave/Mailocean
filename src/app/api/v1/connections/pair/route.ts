import { handlePair } from "@/lib/connect/connections";
import { limited } from "@/lib/connect/limited";

// Anyone may call it: the one-time code decides. A guess has 256 bits against it; the limit keeps the noise down.
export const POST = (request: Request) => limited("ocean-pair", request, 10, () => handlePair(request));
