import { statusApi } from "@/lib/connect/mail";

export const GET = (request: Request) => statusApi.handle(request);
