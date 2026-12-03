import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { DEMO, signIn, uniqueEmail } from "./helpers";

test("devis : patron authentifié → PDF exact → signature simple client → preuve privée", async ({
  page,
  request,
  browser,
}) => {
  await page.goto("/inscription");
  await page.getByLabel("Nom de l'entreprise").fill("Atelier Test Devis");
  await page.getByLabel("Votre métier principal").selectOption("JOINER");
  await page.getByLabel("Votre nom").fill("Nina Martin");
  await page.getByLabel("Adresse e-mail").fill(uniqueEmail("devis"));
  await page.getByLabel("Mot de passe").fill("motdepasse-solide");
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page).toHaveURL(/\/app\/bienvenue/);

  await page.goto("/app/clients/nouveau");
  await page.getByLabel("Nom du client").fill("Mme Durand Test");
  await page.getByLabel("Adresse(s)").fill("5 impasse des Pins, 31500 Toulouse");
  await page.getByRole("button", { name: "Créer le client" }).click();
  await expect(page.getByRole("heading", { name: "Mme Durand Test" })).toBeVisible();
  const clientId = new URL(page.url()).pathname.split("/").at(-1);
  expect(clientId).toBeTruthy();
  const headers = { origin: new URL(page.url()).origin };
  const data = {
    clientId,
    content: {
      title: "Rénovation menuiserie",
      workAddress: "5 impasse des Pins, 31500 Toulouse",
      paymentTerms: "Paiement à réception.",
      issuer: { address: "12 rue du Test, 31500 Toulouse", siret: "12345678901234" },
      lots: [
        {
          title: "Menuiserie",
          lines: [
            {
              description: "Pose de porte",
              quantityMilli: 1500,
              unit: "h",
              unitPriceCents: 5000,
              vatRateBps: 1000,
            },
          ],
        },
      ],
    },
  };
  expect((await request.get("/api/devis")).status()).toBe(401);
  const withoutOrigin = await page.request.post("/api/devis", { data });
  expect(withoutOrigin.status()).toBe(403);
  const created = await page.request.post("/api/devis", { headers, data });
  expect(created.status(), await created.text()).toBe(201);
  const draft = await created.json();
  expect(draft.status).toBe("DRAFT");
  const managerUrl = `/api/devis/${draft.id}`;
  const issued = await page.request.post(`${managerUrl}/emettre`, {
    headers,
    data: { lockVersion: draft.lockVersion },
  });
  expect(issued.status(), await issued.text()).toBe(200);
  const { quote, shareToken } = await issued.json();
  expect(quote.status).toBe("SENT");
  expect(shareToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);

  const outsiders = await browser.newContext({ baseURL: headers.origin });
  try {
    const outsiderPage = await outsiders.newPage();
    await signIn(outsiderPage, DEMO.owner);
    expect((await outsiderPage.request.get(managerUrl)).status()).toBe(404);
  } finally {
    await outsiders.close();
  }

  const publicUrl = "/api/devis-partages";
  const auth = { authorization: `Bearer ${shareToken}` };
  expect((await request.get(publicUrl)).status()).toBe(404);
  const detail = await request.get(publicUrl, { headers: auth });
  expect(detail.ok()).toBe(true);
  expect(detail.headers()["cache-control"]).toContain("no-store");
  const view = await detail.json();
  expect(view).toMatchObject({
    status: "SENT",
    pdfSha256: quote.pdfSha256,
    totals: { netCents: 7500, vatCents: 750, grossCents: 8250 },
  });
  expect(view.shareTokenHash).toBeUndefined();
  const pdfResponse = await request.get(`${publicUrl}/pdf`, { headers: auth });
  expect(pdfResponse.ok()).toBe(true);
  expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
  const pdf = await pdfResponse.body();
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(createHash("sha256").update(pdf).digest("hex")).toBe(view.pdfSha256);

  const signature = {
    decision: "sign",
    accepted: true,
    signerName: "Mme Durand Test",
    pdfSha256: view.pdfSha256,
  };
  const unconfirmed = await request.post(publicUrl, { headers: auth, data: signature });
  expect(unconfirmed.status()).toBe(422);
  const signed = await request.post(publicUrl, {
    headers: auth,
    data: { ...signature, reducedVatAccepted: true },
  });
  expect(signed.status(), await signed.text()).toBe(200);
  expect(await signed.json()).toMatchObject({ status: "SIGNED" });
  expect(
    (
      await request.post(publicUrl, { headers: auth, data: { ...signature, reducedVatAccepted: true } })
    ).status(),
  ).toBe(409);
  expect(await (await request.get(`${publicUrl}/pdf`, { headers: auth })).body()).toEqual(pdf);

  expect((await request.get(`${managerUrl}/preuve`, { headers: auth })).status()).toBe(401);
  const proof = await page.request.get(`${managerUrl}/preuve`);
  expect(proof.ok()).toBe(true);
  expect(proof.headers()["content-disposition"]).toMatch(/attachment.*preuve\.json/);
  expect(await proof.json()).toMatchObject({ signerName: "Mme Durand Test", pdfSha256: view.pdfSha256 });
  const after = await (await page.request.get(managerUrl)).json();
  const edit = await page.request.patch(managerUrl, {
    headers,
    data: { ...data, lockVersion: after.lockVersion },
  });
  expect(edit.status()).toBe(409);
});
