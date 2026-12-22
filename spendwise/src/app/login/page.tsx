import { redirect } from "next/navigation";
import LoginForm from "@/components/auth/LoginForm";
import { getCurrentUser } from "@/server/session";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: { deleted?: string } }) {
  if (await getCurrentUser()) redirect("/dashboard"); // already signed in
  return <LoginForm notice={searchParams.deleted === "1" ? "Your account and all its records were deleted." : undefined} />;
}
