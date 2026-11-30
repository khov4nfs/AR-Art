import { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/adminSession";
import { isRequestOriginTrusted } from "@/features/auth/domain/everie-request-origin";

/**
 * One identity for both EVERIE commerce and AR. The signed everie_session
 * cookie is the only credential; External bearer tokens are not accepted.
 */
export async function getRequestUser(request: Request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    if (!isRequestOriginTrusted(request)) return null;
  }

  const nextRequest = request instanceof NextRequest ? request : new NextRequest(request.url, { headers: request.headers });
  const user = await getSessionUser(nextRequest);
  if (!user) return null;
  return { id: user.id, email: user.email, role: user.role };
}
