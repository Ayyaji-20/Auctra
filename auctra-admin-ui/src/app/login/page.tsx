import type { Metadata } from "next";
import { SignInLayout } from "@/features/session/components/SignInLayout";
import { resolveReturnTo } from "@/lib/navigation/return-to";

export const metadata: Metadata = {
  title: "Login",
};

/** Public login route; `from` is the admin page to return to after sign-in. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { from } = await searchParams;
  return (
    <SignInLayout
      returnTo={resolveReturnTo(typeof from === "string" ? from : undefined, "/admin")}
    />
  );
}
