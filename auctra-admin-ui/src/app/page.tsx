import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ACCESS_TOKEN_COOKIE_NAME } from "@/lib/auth/session";

/** Sends visitors to login or the dashboard. */
export default async function HomePage() {
  const jar = await cookies();
  if (jar.get(ACCESS_TOKEN_COOKIE_NAME)?.value) {
    redirect("/admin");
  }
  redirect("/login");
}
