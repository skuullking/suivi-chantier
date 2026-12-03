"use client";

import { Copy } from "lucide-react";
import { useActionState, useState } from "react";
import { toast } from "sonner";
import { ConfirmButton } from "@/components/app/confirm-button";
import { Field, FormAlert, SubmitButton } from "@/components/forms/form-parts";
import { Button } from "@/components/ui/button";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { createWorkerAccessAction, resetWorkerAccessAction } from "@/server/actions/worker-access";

function WorkerLink({ url }: { url: string }) {
  return (
    <div className="grid max-w-sm gap-2 rounded-lg border p-3">
      <label className="text-muted-foreground text-xs">
        Lien valable 7 jours. Partagez-le uniquement avec cet ouvrier.
        <input
          readOnly
          value={url}
          className="mt-1 w-full rounded border p-1 text-xs"
          data-testid="worker-invitation-link"
          onFocus={(event) => event.currentTarget.select()}
        />
      </label>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            toast.success("Lien copié");
          } catch {
            toast.error("Sélectionnez le lien pour le copier manuellement.");
          }
        }}
      >
        <Copy /> Copier le lien terrain
      </Button>
    </div>
  );
}

export function WorkerInviteForm() {
  const [state, action] = useActionState(createWorkerAccessAction, initialActionState);
  const url = typeof state.data?.url === "string" ? state.data.url : null;
  return (
    <form action={action} className="grid gap-3">
      <FormAlert error={state.error} message={state.message} />
      {url ? <WorkerLink url={url} /> : null}
      <Field name="workerName" label="Nom de l’ouvrier" minLength={2} maxLength={100} required />
      <SubmitButton>Créer le lien terrain</SubmitButton>
    </form>
  );
}

export function WorkerResetButton({ membershipId }: { membershipId: string }) {
  const [state, setState] = useState<ActionState>({});
  const url = typeof state.data?.url === "string" ? state.data.url : null;
  return (
    <div className="relative">
      <ConfirmButton
        title="Générer un nouveau lien terrain ?"
        description="L’ancien lien, le PIN et la session en cours ne fonctionneront plus."
        confirmLabel="Générer le lien"
        onConfirm={async () => setState(await resetWorkerAccessAction(membershipId))}
      >
        <Button type="button" variant="outline" size="sm">
          Nouveau lien / PIN
        </Button>
      </ConfirmButton>
      {url || state.error ? (
        <div className="bg-card absolute right-0 z-10 mt-2 w-72 rounded-lg border p-2 shadow-lg">
          <FormAlert error={state.error} />
          {url ? <WorkerLink url={url} /> : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => setState({})}>
            Fermer
          </Button>
        </div>
      ) : null}
    </div>
  );
}
