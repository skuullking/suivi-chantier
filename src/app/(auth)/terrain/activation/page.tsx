import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAuthContext } from "@/server/auth/context";
import { WorkerPinForm } from "../pin-form";

export const metadata: Metadata = {
  title: "Activer mon accès terrain",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function WorkerActivationPage() {
  const ctx = await getAuthContext();
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1" className="text-2xl">
          Activer mon accès terrain
        </CardTitle>
        <CardDescription>
          Utilisez votre téléphone personnel. Ce lien ne fonctionne qu’une fois.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {ctx ? (
          <p>Un compte est déjà ouvert. Déconnectez-vous de ce compte, puis rouvrez le lien reçu.</p>
        ) : (
          <WorkerPinForm activation />
        )}
      </CardContent>
    </Card>
  );
}
