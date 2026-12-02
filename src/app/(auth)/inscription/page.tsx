import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAuthContext, homePathForRole } from "@/server/auth/context";
import { env } from "@/server/env";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Créer mon compte" };

export default async function SignUpPage() {
  const ctx = await getAuthContext();
  if (ctx) redirect(homePathForRole(ctx.role));
  const signUpEnabled = env().SIGN_UP_ENABLED;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-3xl">
          Créer mon entreprise
        </CardTitle>
        <CardDescription>
          {signUpEnabled
            ? "14 jours d’essai gratuit, sans carte bancaire."
            : "Les inscriptions sont temporairement fermées."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {signUpEnabled && <SignUpForm />}
        <p className="text-muted-foreground text-center text-sm">
          Déjà inscrit ?{" "}
          <Link href="/connexion" className="text-ink-900 font-semibold underline">
            Se connecter
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
