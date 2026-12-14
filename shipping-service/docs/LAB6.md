# Lab 6 : conteneurisation du service Shipping

Responsable : Karany Mohamed Amine. Fichiers : `Dockerfile`, `.dockerignore`, `compose.yaml`.

## Partie II : conteneurisation

**4. Environnement d'exécution**
- a. Node.js 24 ou plus. SQLite vient de `node:sqlite`, intégré à Node : aucun module natif à compiler. Seule dépendance npm : `amqplib` (consumer RabbitMQ).
- b. `node:24-trixie-slim` : image Debian allégée, avec Node 24 et le même système que les images du handout. Elle est plus petite que l'image complète. Alpine serait encore plus petite, mais utilise une autre bibliothèque C (musl) : je garde Debian pour la compatibilité avec les autres services.
- c. `FROM node:24-trixie-slim`

**5. Fichiers de l'application**
- a. `package.json`, `package-lock.json` et le dossier `backend/` (`services/shipping`, `shared`, `infrastructure`).
- b. Exclus par `.dockerignore` : `node_modules/` (réinstallés dans l'image), `tests/` et `scripts/` (outils de développement), `.env` et `.env.example` (configuration et clés : jamais dans l'image), `.git/`, la documentation, les fichiers Compose, les journaux, et `backend/data/` et `*.sqlite*` (bases locales à ne pas embarquer). Le build est plus rapide et l'image ne contient ni secret ni données.
- c. `WORKDIR /app`

**6. Dépendances et cache**
- a. `npm ci --omit=dev` : installation exacte d'après `package-lock.json`, sans dépendances de développement.
- b. Avant. Les fichiers `package*.json` changent rarement, alors que le code change souvent. En les copiant d'abord, Docker réutilise la couche d'installation tant que les dépendances ne changent pas, et ne la refait pas à chaque modification du code.
- c. `COPY package*.json ./`, `RUN npm ci --omit=dev`, puis `COPY . .`

**7. Exécution**
- a. Port 8086 : `EXPOSE 8086`. Le service doit écouter sur `0.0.0.0` (`HOST=0.0.0.0` dans l'image), sinon il est injoignable depuis l'extérieur du conteneur.
- b. `CMD ["node", "backend/services/shipping/index.mjs"]`
- c. Non. `EXPOSE` documente seulement le port. Pour y accéder depuis la machine hôte, il faut le publier avec `-p 8086:8086` (ou `ports:` dans Compose).

**8. Optimisation**
- a. Non : le code JavaScript s'exécute tel quel, sans compilation ni outil de build.
- b. Un build multi-étapes n'apporterait rien. Il sert à laisser les outils de compilation (comme `python3`, `make` et `g++` pour Orders) hors de l'image finale. Ici il n'y en a aucun et on n'installe que les dépendances de production, donc la deuxième étape contiendrait les mêmes fichiers.

**9. Construction et validation**
```powershell
docker build -t shipping-service:1.0 .
docker run -d --name shipping-service -p 8086:8086 `
  -e INTERNAL_KEY=une_cle_locale_de_32_caracteres_minimum `
  -e RABBITMQ_ENABLED=false `
  -v shipping_data:/data shipping-service:1.0
docker ps
docker logs shipping-service
Invoke-RestMethod http://localhost:8086/health
```
Les routes `/api/shipments*` exigent Auth et Orders. Pour valider les routes sans eux, utiliser les endpoints internes :
```powershell
$h = @{ "X-Internal-Key" = "une_cle_locale_de_32_caracteres_minimum" }
$o = '{"order":{"id":"o1","userId":"u1","status":"PAID","customer":{"name":"A","address":"1 rue","city":"Casa"}}}'
Invoke-RestMethod -Method POST -Headers $h -ContentType "application/json" -Body $o http://localhost:8086/internal/shipments/o1/prepare
Invoke-RestMethod -Method POST -Headers $h -ContentType "application/json" -Body '{"status":"SHIPPED"}' http://localhost:8086/internal/shipments/o1/advance
```
Ne pas utiliser `--env-file .env` avec le `.env` local : il contient `HOST=127.0.0.1`, ce qui rend le service injoignable dans le conteneur.

## Partie III : Docker Hub et Compose

**10. Publication et architecture**
- a.
```powershell
docker login
docker tag shipping-service:1.0 med25amine/shipping-service:1.0
docker push med25amine/shipping-service:1.0
```
Un coéquipier le récupère avec `docker pull med25amine/shipping-service:1.0` (dépôt public, ou membre ajouté au dépôt privé : jamais de partage du mot de passe).
- b. Services de l'architecture : auth, catalog, inventory, orders, payments, shipping, la gateway (qui contient le registre), RabbitMQ, et Kafka et Analytics pour les événements. Le fichier `compose.yaml` de ce dossier ne couvre que Shipping et RabbitMQ, avec `image:` et sans `build:`. Le `compose.yaml` d'équipe regroupe les images de tous les membres.

**11. Réseau et ports**
- a. Non : `localhost` dans un conteneur désigne ce conteneur lui-même. Compose crée un réseau commun avec une résolution DNS par nom de service. Shipping joint RabbitMQ par `amqp://lab4:lab4-local@rabbitmq:5672`, Auth par `http://auth-service:8081` et Orders par `http://orders-service:8084` (variables `RABBITMQ_URL`, `AUTH_URL`, `ORDERS_URL`). Pour s'enregistrer dans le registre de la gateway (Lab 5), il définit `REGISTRY_URL=http://api-gateway:8080` et `ADVERTISE_HOST=shipping-service`, sinon il annoncerait `127.0.0.1`, injoignable depuis la gateway.
- b. Seule la gateway doit être accessible depuis l'extérieur (point d'entrée unique, services non exposés). Le port 8086 est publié dans ce `compose.yaml` uniquement pour les tests individuels : il est à retirer dans le compose d'équipe. Les ports RabbitMQ 5672 (pour `publish:test` depuis la machine hôte) et 15673 (interface de gestion) sont publiés sur `127.0.0.1` pour la démonstration seulement.

**12. Persistance**
- a. La base SQLite de Shipping (expéditions et annulations mémorisées) et les messages durables de RabbitMQ.
- b. Volumes nommés : `shipping_data` monté sur `/data` (`DATA_DIR=/data`) et `rabbitmq_data` sur `/var/lib/rabbitmq`. Ils survivent à `docker compose down` ; seul `docker compose down -v` les supprime.

**13. Déploiement et validation**
```powershell
copy .env.example .env     # puis y garder INTERNAL_KEY (32 caractères minimum)
docker compose config
docker compose up -d
docker compose ps
docker compose logs shipping-service
```
`docker compose up -d` récupère les images manquantes, crée le réseau et les volumes, et démarre l'ensemble. Vérification de la file RabbitMQ depuis la machine hôte (installation Node requise) :
```powershell
npm install
npm run publish:test order-101 user-1
```
La vérification de l'architecture complète sur la machine d'un membre se fait en équipe, avec les images de tous.

