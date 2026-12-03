# Ouvrivo : contrat d’API devis et signature

Cette branche livre le serveur, pas les écrans. L’éditeur patron/bureau et la page de signature sur mobile restent à brancher. Aucun e-mail, SMS, paiement ou lien de suivi chantier n’est envoyé automatiquement. L’émission des devis ne dépend ni de Meta ni d’un autre prestataire externe.

## Patron et bureau

La session Ouvrivo est requise ; les ouvriers ont un 403 et une autre organisation reçoit un 404 si elle demande un devis qui ne lui appartient pas. Les mutations utilisent le cookie de session, exigent une origine de même hôte et du JSON. Traiter un 409 comme un conflit : recharger le devis avant de proposer de rejouer la modification. Les erreurs JSON exposent `error.code`, `error.message` et, pour les erreurs de saisie, `error.fields` indexés par chemin.

| Méthode et route                      | Utilisation                                                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/devis?page=1`               | `{ items, page, hasMore }`, 50 par page, devis récents en premier.                                                          |
| `POST /api/devis`                     | Crée un brouillon ; corps ci-dessous. Renvoie le devis et son `lockVersion`.                                                |
| `GET /api/devis/:id?version=1`        | Détail et historique ; sans version, affiche la version active.                                                             |
| `PATCH /api/devis/:id`                | Remplace le brouillon : mêmes champs qu’à la création et `lockVersion`.                                                     |
| `GET /api/devis/:id/pdf?version=1`    | Aperçu PDF marqué brouillon, ou PDF original exact si émis.                                                                 |
| `POST /api/devis/:id/emettre`         | Attribue la référence, fige le PDF et donne `{ quote, shareToken }`.                                                        |
| `POST /api/devis/:id/lien`            | Remplace le jeton et invalide l’ancien. Renvoie un nouveau `shareToken`.                                                    |
| `POST /api/devis/:id/revoquer`        | Coupe l’accès client ; `shareToken: null`.                                                                                  |
| `POST /api/devis/:id/reviser`         | Un devis émis non signé devient un nouveau brouillon. L’ancien lien est désactivé ; le PDF ancien est conservé côté bureau. |
| `GET /api/devis/:id/preuve?version=1` | Preuve JSON téléchargeable, avec données personnelles du signataire ; n’apparaît jamais dans l’API client.                  |

Pour ces quatre actions POST sur un devis existant, envoyer uniquement `{ "lockVersion": 1 }` avec la dernière valeur reçue. Le numéro a la forme `DEV-2026-0001`, croît par entreprise et par année (fuseau de l’entreprise) et reste identique entre les versions. Un devis signé ne peut pas être remis en brouillon. Les avenants restent un travail distinct. Les statuts sont `DRAFT`, `SENT`, `SIGNED`, `REFUSED`, `EXPIRED` ; l’expiration est dérivée de l’échéance sans tâche planifiée. `SENT` signifie « PDF émis et prêt à partager », pas « reçu par le client ». Ne dire « envoyé » à l’écran qu’après une action de partage réelle.

### Corps d’un brouillon

```json
{
  "clientId": "id-client",
  "siteId": null,
  "content": {
    "title": "Isolation des combles",
    "workAddress": "12 rue des Lilas, 69000 Lyon",
    "executionTerms": "Intervention estimée en février.",
    "conditions": "Conditions particulières convenues avec le client.",
    "paymentTerms": "Virement à réception du chantier.",
    "validityDays": 30,
    "discountBps": 0,
    "issuer": {
      "legalName": "Exemple SARL",
      "address": "4 rue du Bois, 69000 Lyon",
      "siret": "12345678901234",
      "vatNumber": "FR…",
      "insurance": "Assureur, référence, zone géographique de couverture.",
      "legalMentions": "Mentions propres à l’entreprise et au chantier.",
      "brandColor": "#207d6f"
    },
    "lots": [
      {
        "title": "Préparation",
        "lines": [
          {
            "description": "Pose d’isolant",
            "unit": "m²",
            "quantityMilli": 1250,
            "unitPriceCents": 4000,
            "vatRateBps": 550,
            "kind": "BASE"
          }
        ]
      }
    ]
  }
}
```

- `siteId` est facultatif. S’il est présent, le chantier doit appartenir à l’entreprise **et** au même client. Son adresse sert en l’absence de `workAddress`.
- À l’émission, renseigner l’adresse du client dans sa fiche, le lieu des travaux, le SIRET sur 14 chiffres, l’adresse entreprise, les conditions de paiement et au moins une ligne incluse. Le nom, le téléphone, l’e-mail, l’adresse et le logo du profil entreprise sont utilisés quand disponibles ; le nom et l’adresse peuvent être ajustés sur le brouillon. Le logo facultatif est chargé depuis le stockage interne. Les mentions d’assurance, les délais et les autres mentions dépendent de la situation : le serveur ne les invente pas.
- Quantité en millièmes (`1250` = 1,25), prix HT en centimes et taux en points de base (`0`, `550`, `1000`, `2000`). `zeroVatReason` dans `content` est obligatoire pour une ligne incluse à 0 %. Le patron choisit le taux applicable ; n’en sélectionner aucun d’après le seul intitulé des travaux.
- Les lignes peuvent être `BASE`, `OPTION_INCLUDED` ou `OPTION_EXCLUDED`. Une option exclue est affichée séparément mais ne compte pas dans l’accord, le total ou la TVA ; seul le bureau peut modifier l’inclusion en brouillon.
- Le serveur arrondit chaque montant HT de ligne au centime (demi-centime vers le haut), regroupe les lignes incluses par taux, applique et arrondit la remise sur chaque base, puis arrondit la TVA par taux. Le résultat `totals` contient `lots` (dont `lineNetCents` et `netCents`, avant remise), `vat` (`rateBps`, `netCents`, `taxCents`, `discountCents`), `beforeDiscountCents`, `discountCents`, `netCents`, `vatCents` et `grossCents`. Le serveur refuse les champs inconnus (dont les totaux soumis par le navigateur) et limite un devis à 300 lignes.
- L’aperçu brouillon réutilise la même mise en page, avec le marquage brouillon au lieu de la référence et des dates définitives. Le document émis est persistant et renvoyé octet pour octet ; modifier ensuite une fiche client ne modifie pas ce qui lui a été proposé. Les polices standard PDF prennent en charge le français et WinAnsi ; un texte incompatible est refusé avec un message explicite avant émission plutôt que généré en caractères corrompus.

## Client sans compte

Ne pas transmettre le jeton en query string, chemin, log, analytique ou e-mail non autorisé. L’écran public pourra utiliser un lien du type `/devis-client#<jeton>` : le fragment reste dans le navigateur, qui place le jeton dans le header `Authorization: Bearer <jeton>`. Cette page n’est **pas** livrée dans cette PR. Sur cette page, ne pas ajouter de scripts tiers ; configurer `Referrer-Policy: no-referrer`. Le serveur ne stocke que le SHA-256 du jeton et ne peut pas redonner l’ancien ; pour récupérer un jeton perdu, utiliser la rotation. Tous les endpoints sont privés, non indexables et non mis en cache. Jeton expiré, révoqué, version remplacée ou client anonymisé : 404 sans détail.

| Méthode et route              | Utilisation                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/devis-partages`     | Document, montants, statut, `pdfSha256`, libellé de consentement et mention TVA réduite si nécessaire.                                 |
| `GET /api/devis-partages/pdf` | PDF original et header `X-Document-SHA256`. Pour ouvrir en aperçu depuis l’interface, faire un fetch avec Bearer, puis ouvrir le Blob. |
| `POST /api/devis-partages`    | Accepte ou refuse, en envoyant l’empreinte affichée.                                                                                   |

Signature :

```json
{
  "decision": "sign",
  "accepted": true,
  "signerName": "Camille Noël",
  "pdfSha256": "<empreinte hexadécimale fournie par le GET>",
  "reducedVatAccepted": true
}
```

Afficher une case non pré-cochée « Bon pour accord » et, si `reducedVatNotice` est non nul, une case séparée de certification TVA réduite reprenant exactement le texte renvoyé. Ne jamais fixer `accepted` ou `reducedVatAccepted` à true sans geste du client ; l’option TVA est facultative hors taux réduit. Pour refuser, envoyer `{ "decision": "refuse", "pdfSha256": "..." }`. Les décisions concurrentes n’aboutissent qu’une fois et une ancienne empreinte ne peut pas signer une nouvelle version. Une fois signé, le même lien permet la relecture jusqu’à son expiration/révocation.

## Preuves, RGPD et pilote

La signature est simple, pas qualifiée : la personne saisit son nom, accepte, et le serveur conserve l’heure, l’IP disponible via le proxy, le texte accepté et le SHA-256 du PDF exact. Le lien partagé est une capacité, pas une preuve d’identité vérifiée ni un horodatage délivré par un tiers de confiance. Restreindre les preuves aux équipes habilitées et configurer le proxy d’entrée pour ne pas accepter des en-têtes IP injectés par le client. Pas de paiement ou d’acompte intégré ici. Ne pas supprimer un dossier contractuel sans vérifier les obligations et délais de conservation.

Avant usage réel : faire relire le PDF, les mentions nécessaires au métier et le parcours de consentement par l’artisan pilote et le conseil compétent. Références : [TVA sur les travaux de logement](https://www.impots.gouv.fr/professionnel/questions/quel-taux-de-tva-appliquer-pour-les-travaux-realises-dans-les-logements) et [article 1367 du Code civil](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032042456/2026-07-08). Préparer séparément l’écran de signature, la création/préparation du chantier, son lien de suivi et le test réel ; ce module serveur ne valide pas à lui seul le jalon du cahier des charges.
