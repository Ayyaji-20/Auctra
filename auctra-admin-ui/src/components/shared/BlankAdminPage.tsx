import Link from "next/link";

/** Intentionally empty canvas; the shell provides nav and header. */
export function BlankAdminPage() {
return (
<div className="flex min-h-[calc(100vh-64px)] flex-col items-center justify-center px-4 text-center">
<h1 className="text-2xl text-[var(--primary)] font-semibold">
This page is coming soon!
</h1>

  <p className="mt-3 text-gray-500">
    We&apos;re working on bringing this page to you. In the meantime, head back to the{" "}
    <Link
      href="/admin"
      className="font-medium text-[var(--primary)] hover:underline"
    >
      Dashboard
    </Link>{" "}
    to continue your work.
  </p>
</div>

);
}