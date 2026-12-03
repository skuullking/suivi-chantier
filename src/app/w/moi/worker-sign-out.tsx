"use client";

import { LogOut } from "lucide-react";
import { useState, useTransition } from "react";
import { listQueue } from "@/lib/offline-queue";
import { signOutWorkerAction } from "@/server/actions/auth";

async function clearOfflinePages() {
  const controller = navigator.serviceWorker?.controller;
  if (controller) {
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      const finish = () => {
        window.clearTimeout(timer);
        channel.port1.close();
        resolve();
      };
      const timer = window.setTimeout(finish, 1_000);
      channel.port1.onmessage = finish;
      controller.postMessage({ type: "clear-worker-pages" }, [channel.port2]);
    });
  }
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("cl-pages-")).map((key) => caches.delete(key)));
  }
}

export function WorkerSignOut() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  return (
    <div className="grid gap-2">
      {error ? (
        <p role="alert" className="text-sm">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={pending}
        className="border-ink-800 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl border-2 bg-white text-lg font-bold"
        onClick={() =>
          startTransition(async () => {
            setError("");
            if (!navigator.onLine) {
              setError("Reconnectez-vous au réseau avant de vous déconnecter.");
              return;
            }
            try {
              const queue = await listQueue();
              if (queue.actions.length || queue.uploads.length) {
                setError("Attendez la synchronisation des envois avant de vous déconnecter.");
                return;
              }
              await clearOfflinePages();
            } catch {
              setError(
                "Impossible de vérifier les données hors ligne. Réessayez depuis votre navigateur habituel.",
              );
              return;
            }
            await signOutWorkerAction();
          })
        }
      >
        <LogOut className="size-5" aria-hidden /> Se déconnecter
      </button>
    </div>
  );
}
