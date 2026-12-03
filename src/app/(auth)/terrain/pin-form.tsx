"use client";

import { useActionState, useSyncExternalStore } from "react";
import { Field, FormAlert, SubmitButton } from "@/components/forms/form-parts";
import { initialActionState } from "@/lib/action-state";
import { activateWorkerAction, signInWorkerAction } from "@/server/actions/worker-access";

function subscribe(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}
const readToken = () => window.location.hash.slice(1);
const serverToken = () => null;

export function WorkerPinForm({ activation = false }: { activation?: boolean }) {
  const token = useSyncExternalStore(subscribe, readToken, serverToken);
  const [state, action] = useActionState(
    activation ? activateWorkerAction : signInWorkerAction,
    initialActionState,
  );
  if (activation && token === null) return <p className="text-sm">Chargement du lien…</p>;
  if (activation && !/^[A-Za-z0-9_-]{43}$/.test(token ?? "")) {
    return <FormAlert error="Rouvrez le lien d’activation complet envoyé par votre responsable." />;
  }
  return (
    <form action={action} className="grid gap-4">
      <FormAlert error={state.error} />
      {activation ? <input type="hidden" name="activation" value={token ?? ""} /> : null}
      <Field
        name="pin"
        label={activation ? "Choisir un code PIN" : "Votre code PIN"}
        type="password"
        inputMode="numeric"
        autoComplete={activation ? "new-password" : "current-password"}
        pattern="[0-9]{4}"
        maxLength={4}
        className="[&_input]:min-h-14 [&_input]:text-lg"
        required
      />
      {activation ? (
        <Field
          name="pinConfirmation"
          label="Confirmer le code PIN"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          pattern="[0-9]{4}"
          maxLength={4}
          className="[&_input]:min-h-14 [&_input]:text-lg"
          required
        />
      ) : null}
      <SubmitButton className="min-h-14 text-base">
        {activation ? "Activer mon accès" : "Ouvrir mon espace terrain"}
      </SubmitButton>
    </form>
  );
}
