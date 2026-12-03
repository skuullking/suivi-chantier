# Liste de contrôle d’un pilote Ouvrivo

Le pilote est un essai sur chantier, pas la pile de démonstration. Tant que les vérifications réelles ci-dessous ne
sont pas faites et datées, le pilote n’est **pas** validé.

## 1. Configurer et démarrer

1. Prenez un serveur dédié au pilote (pas de réutilisation de la base ni des volumes d’une démo). Configurez son
   DNS, ouvrez TCP 80/443 et installez Docker Compose v2. Le document [README](../README.md#7-mise-en-production-proxmox-vps)
   donne les variables de base. Les secrets vont dans `.env.production`, jamais dans Git ; limitez les accès à ce fichier.
2. Fermez l’inscription et désactivez les outils de développement et les données de démo :

   ```dotenv
   ENABLE_DEV_TOOLS=false
   SEED_DEMO=false
   SIGN_UP_ENABLED=false
   JOBS_MODE=queue
   MAIL_DRIVER=smtp
   SMTP_HOST=smtp.votre-domaine.fr
   WHATSAPP_PROVIDER=disabled
   TRANSCRIPTION_PROVIDER=whisper
   LLM_PROVIDER=anthropic
   OCR_PROVIDER=tesseract
   BILLING_ENABLED=false
   ```

   Complétez les paramètres de chaque service, notamment SMTP, e-mail entrant, Whisper et Claude (ou une API
   compatible). Voir [les services réels](BRANCHER_LES_SERVICES.md).
   `WHATSAPP_PROVIDER=disabled` conserve le parcours lien + PIN ; le patron partage le lien manuellement.
   En mode Meta, les quatre identifiants et secrets Meta sont attendus. Si la facturation n’est pas utilisée,
   laissez-la désactivée.

3. Sur l’hôte, utilisez toujours les deux fichiers Compose pour ce pilote :

   ```bash
   export COMPOSE_FILE=docker-compose.yml:docker-compose.pilot.yml
   docker compose config --quiet
   mkdir -p -m 700 backups
   docker compose run --build --no-deps --rm migrate tsx scripts/check-pilot-config.ts
   docker compose up -d --build
   docker compose ps --all
   ```

   Le premier contrôle ne contacte aucun service et ne montre pas les secrets. Le démarrage refuse aussi cette
   configuration en amont des migrations si elle est invalide. Attendez la réussite du conteneur `migrate`,
   l’état sain de `app` et le démarrage du worker et de Caddy. Mailpit ne doit pas tourner : si une démo avait
   été lancée par erreur sous le même projet, utilisez un nouveau serveur/projet au lieu de reprendre ses données.
   Conservez `COMPOSE_FILE` dans le contexte des commandes de sauvegarde et de déploiement (y compris les tâches cron).

4. Créez le compte patron depuis le serveur avec la commande ci-dessous. Elle crée une organisation réelle,
   ne précharge pas de données de démo, n’envoie pas d’e-mail et ne rouvre pas les inscriptions. Le mot de passe
   n’est pas placé dans l’historique ni dans les arguments Docker :

   ```bash
   read -rs -p 'Mot de passe temporaire du patron : ' PILOT_OWNER_PASSWORD; printf '\n'
   printf '%s\n' "$PILOT_OWNER_PASSWORD" |
     docker compose run --rm --no-deps -T app tsx scripts/create-pilot-owner.ts \
       "Nom de l'entreprise" "Prénom Nom" "patron@votre-domaine.fr"
   unset PILOT_OWNER_PASSWORD
   ```

   Le patron peut ensuite se connecter à `/connexion` et définir un mot de passe personnel via le lien de
   réinitialisation adressé à sa propre boîte.

## 2. Vérifications avant chaque pilote

- Exécutez depuis un autre réseau : `node scripts/check-pilot-http.mjs https://votre-domaine.fr`.
  Un état vert vérifie la redirection HTTP → HTTPS, le certificat vu du poste de test, la santé PostgreSQL/stockage,
  l’accueil, la redirection en connexion de `/app` et `/w`, le refus d’un lien invalide sur `/s` et l’absence de
  simulateurs `/dev`. Ce test n’envoie pas de message et **ne remplace pas** un test avec les comptes et un vrai lien.
- Connectez un patron, ouvrez un accès ouvrier sur un vrai téléphone et ouvrez un vrai lien client dans un
  navigateur distinct. Vérifiez le chemin de la photo et du vocal (capture, réseau retrouvé, traitement réel,
  confirmation par le patron et visibilité client). Vérifiez que l'inscription publique reste fermée.
- Utilisez des destinataires de test approuvés : vérifiez la réception d’un e-mail SMTP réel, le dépôt entrant,
  la transcription du vocal, un classement/résumé IA réel et l’OCR d’un document. Pour un pilote sans Meta,
  vérifiez qu’aucun message WhatsApp n’est attendu et que l’envoi manuel du lien suffit ; pour Meta, testez
  l’envoi et la réception réels. Notez le résultat, la date, le commit, le domaine et le responsable du test.
- Quand les devis sont intégrés à l’interface, faites signer un devis sur un chantier réel et ouvrez le lien de
  suivi côté client ; une démo d’écran ne clôture pas ce jalon.

## 3. Sauvegarder et répéter la restauration

1. `./scripts/backup.sh` crée une archive locale privée (base et fichiers). Copiez-la chiffrée hors du serveur
   avec une rétention appropriée. Notez le commit utilisé. Vérifiez l’accès à une copie hors machine.
   Pour une capture cohérente des fichiers et de la base, planifiez un créneau sans téléversement, purge ou
   traitement : la base métier (schéma public) est lue en instantané, le stockage est copié après.
   Les tâches de fond en file ne sont pas incluses.
2. Depuis le même commit, lancez `./scripts/rehearse-restore.sh /chemin/de/la/copie.tar.gz` sur un hôte Docker
   autorisé à traiter ces données. N’utilisez que des archives de confiance. La commande crée un projet de
   récupération aux volumes neufs et au réseau interne, sans exposer de ports ni lancer l’application ou le
   worker ; elle ignore `.env.production`. Elle migre la base isolée, restaure, relit les nombres de lignes et
   compare les empreintes des fichiers depuis le stockage. Elle retire ses conteneurs et ses volumes temporaires.
   Notez succès/échec et durée. Un essai ne valide pas l’accès à des identifiants ou services de production.
3. En situation réelle, ne restaurez jamais sur une cible active à l’aveugle. Faites une sauvegarde de la
   cible, sélectionnez le même commit que l’archive, vérifiez le projet Docker et répétez la restauration isolée.
   `./scripts/restore.sh` demande confirmation puis arrête l’application et le worker pendant la restauration.
   S’il échoue, ils restent arrêtés. Préférez un volume/bucket neuf pour éviter les fichiers résiduels ;
   ne supposez pas que le stockage et PostgreSQL se rétablissent en bloc si une copie de fichier échoue.
