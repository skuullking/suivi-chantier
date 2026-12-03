import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAuthContext, homePathForRole } from "@/server/auth/context";
import { WORKER_DEVICE_COOKIE } from "@/server/auth/worker-device";
import { WorkerPinForm } from "./pin-form";

export const metadata: Metadata = { title: "Connexion terrain", robots: { index: false, follow: false } };

export default async function WorkerSignInPage() {
  const ctx = await getAuthContext();
  if (ctx) redirect(homePathForRole(ctx.role));
  const hasDevice = (await cookies()).has(WORKER_DEVICE_COOKIE);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          Connexion terrain
        </CardTitle>
        <CardDescription>Pas besoin d’adresse e-mail ni de WhatsApp.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {hasDevice ? (
          <WorkerPinForm />
        ) : (
          <p>Ouvrez sur ce téléphone le lien d’activation envoyé par votre responsable.</p>
        )}
        <Link href="/connexion" className="text-sm underline">
          Connexion par e-mail
        </Link>
      </CardContent>
    </Card>
  );
}
