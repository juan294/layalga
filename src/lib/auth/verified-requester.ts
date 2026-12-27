import { googleGuest } from "@/lib/auth/google-guest";
import { lookUpSessionUser } from "@/lib/auth/session-user";
import { createClient } from "@/lib/supabase/server";

export async function lookUpRequester() {
  return googleGuest(await lookUpSessionUser(await createClient()));
}

export async function verifiedRequester() {
  const requester = await lookUpRequester();
  return requester.status === "ok"
    ? { userId: requester.userId, email: requester.email }
    : null;
}
