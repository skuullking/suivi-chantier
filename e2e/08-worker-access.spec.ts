import { expect, test, type Page } from "@playwright/test";
import { DEMO, signIn } from "./helpers";

async function activate(page: Page, link: string, pin: string) {
  await page.goto(link);
  await page.getByLabel("Choisir un code PIN").fill(pin);
  await page.getByLabel("Confirmer le code PIN").fill(pin);
  await page.getByRole("button", { name: "Activer mon accès" }).click();
}

test("un ouvrier rejoint le terrain sans e-mail ni Meta, puis réactive son accès après réinitialisation", async ({
  page,
  browser,
  baseURL,
}) => {
  await signIn(page, DEMO.owner);
  await page.goto("/app/equipe");
  await page.getByLabel("Nom de l’ouvrier").fill("Alex Terrain");
  await page.getByRole("button", { name: "Créer le lien terrain" }).click();
  const linkField = page.getByTestId("worker-invitation-link");
  await expect(linkField).toBeVisible();
  const link = await linkField.inputValue();
  expect(link).toContain("/terrain/activation#");

  const worker = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true });
  const unrelated = await browser.newContext({ baseURL });
  try {
    const field = await worker.newPage();
    await activate(field, link, "0381");
    await expect(field).toHaveURL(/\/w$/);
    await expect(field.getByRole("heading", { name: "Ma journée" })).toBeVisible();
    await field.goto("/app/equipe");
    await expect(field).toHaveURL(/\/w$/);
    await field.goto("/w/moi");
    await field.getByRole("button", { name: "Se déconnecter" }).click();
    await expect(field).toHaveURL(/\/terrain$/);
    await field.getByLabel("Votre code PIN").fill("1234");
    await field.getByRole("button", { name: "Ouvrir mon espace terrain" }).click();
    await expect(field.getByText("Code PIN incorrect.")).toBeVisible();
    await field.getByLabel("Votre code PIN").fill("0381");
    await field.getByRole("button", { name: "Ouvrir mon espace terrain" }).click();
    await expect(field).toHaveURL(/\/w$/);

    const otherPhone = await unrelated.newPage();
    await activate(otherPhone, link, "7451");
    await expect(otherPhone.getByText(/Ce lien a expiré ou a déjà été utilisé/)).toBeVisible();

    await page.reload();
    const row = page.getByTestId("member-row").filter({ hasText: "Alex Terrain" });
    await row.getByRole("button", { name: "Nouveau lien / PIN" }).click();
    await page.getByRole("button", { name: "Générer le lien" }).click();
    const newLink = row.getByTestId("worker-invitation-link");
    await expect(newLink).toBeVisible();
    await field.goto("/w");
    await expect(field).toHaveURL(/\/connexion\?/);
    await activate(otherPhone, await newLink.inputValue(), "7451");
    await expect(otherPhone).toHaveURL(/\/w$/);
  } finally {
    await worker.close();
    await unrelated.close();
  }
});
