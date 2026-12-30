# Shipping Service (port 8086)

Node.js 24 + PostgreSQL (`pg`). Dépendances npm : `amqplib` (Lab 4, RabbitMQ) et `pg` (Lab 8, PostgreSQL). Responsable : Karany Mohamed Amine.

Image Docker : `med25amine/shipping-service:3.1` (https://hub.docker.com/r/med25amine/shipping-service)

## Lancement

### Avec Docker Compose (PostgreSQL + RabbitMQ + Shipping)

```powershell
cd shipping-service
cp .env.example .env
```

Dans `.env`, définir `INTERNAL_KEY` (32 caractères minimum, la même que les autres services) et `DB_PASSWORD`. Puis :

```powershell
docker compose up -d
curl http://localhost:8086/health
```

### En local (Node)

```powershell
cd shipping-service
cp .env.example .env
npm install
docker compose up -d postgres rabbitmq
npm start
```

Avec `docker compose`, PostgreSQL est exposé sur `127.0.0.1:5433` et RabbitMQ sur `127.0.0.1:5673` : dans `.env`, mettre `DB_PORT=5433` et `RABBITMQ_URL=amqp://lab4:lab4-local@127.0.0.1:5673`.

Vérification : `curl http://127.0.0.1:8086/health`.

Côté frontend, dans `src/config/backend.js` : `SHIPPING: "rest"` (seule modification du frontend).

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `INTERNAL_KEY` | Clé des appels internes (32 caractères minimum) |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` | Connexion PostgreSQL |
| `DB_PASSWORD` | Mot de passe PostgreSQL (obligatoire, jamais dans le code ni dans l'image) |
| `RABBITMQ_URL`, `RABBITMQ_QUEUE`, `RABBITMQ_ENABLED` | Consumer RabbitMQ (Lab 4) |
| `AUTH_URL`, `ORDERS_URL` | URL des services Auth et Orders |

## Endpoints

- `GET /api/shipments`
- `GET /api/shipments/order/{orderId}`
- `POST /api/shipments` : `{"orderId": "order-123", "address": {"name": "...", "address": "...", "city": "..."}}`
- `PATCH /api/shipments/{id}/status` : `{"status": "SHIPPED"}`
- `GET /health`
- Internes (en-tête `X-Internal-Key`) : `POST /internal/shipments/{orderId}/prepare`, `/advance` et `/cancel`

## Règles

- La commande doit être `PAID` pour créer une expédition. Une seule par commande.
- Statuts : `PREPARING → SHIPPED → IN_TRANSIT → DELIVERED`, sans saut (409). `CANCELLED` possible depuis `PREPARING`, refusé après expédition (409).
- L'adresse envoyée doit correspondre à celle de la commande (400 sinon).
- Chaque utilisateur ne voit que ses expéditions.
- Erreurs : `{"message": "...", "requestId": "..."}`.

## Communications interservices

| De → vers | Appel | Pourquoi |
|---|---|---|
| Frontend → Shipping | `POST /api/shipments` | Créer l'expédition après le paiement |
| Frontend → Shipping | `PATCH /api/shipments/{id}/status` | Faire avancer le suivi |
| Shipping → Auth | `GET /api/auth/me` | Identifier l'utilisateur |
| Shipping → Orders | `GET /api/orders/{id}` | Vérifier le propriétaire et l'adresse de la commande |
| Shipping → Orders | `POST /internal/orders/{id}/action` | Demander PREPARE, SHIP, TRANSIT, DELIVER ou CANCEL : Orders coordonne les états |
| Orders → Shipping | `POST /internal/shipments/{orderId}/prepare`, `/advance`, `/cancel` | Appliquer la décision d'Orders |
| Payments → RabbitMQ → Shipping | file `msoa.shipping.prepare.v1` | Préparer l'expédition après paiement sans attendre Shipping |

## Dépendances

Les routes `/api/shipments*` exigent que Auth (8081) et Orders (8084) soient disponibles : il n'y a pas de mode simulé pour Orders. Le consumer RabbitMQ n'a besoin que de RabbitMQ ; sans broker, Shipping reste utilisable en REST (nouvelle tentative toutes les 2 s). `RABBITMQ_ENABLED=false` désactive le consumer.

## Lab 4 : communication asynchrone (RabbitMQ)

Shipping est le **consumer** de la file `msoa.shipping.prepare.v1` (scénario 2 : traitement fiable en arrière-plan). Le producer est Payments.

- Code : `backend/services/shipping/consumer.mjs` (consumer) et `repository.mjs` (`prepareShipment`, partagée avec la route interne `/prepare`).
- File durable ; ACK manuel après l'écriture en base ; `prefetch(1)`.
- Idempotence : une commande ayant déjà une expédition est ignorée (redelivery sans doublon).
- Annulation avant livraison : `/cancel` sans expédition est mémorisée (table `cancelled_orders`) ; la demande tardive ne crée pas d'expédition.
- Message invalide : `nack` sans requeue, il arrive dans `msoa.shipping.prepare.v1.dead`. Erreur temporaire : `nack` avec requeue.

### Contrat du message (à respecter par le producer)

```json
{
  "type": "shipment.prepare",
  "version": 1,
  "messageId": "payment-id",
  "order": {
    "id": "order-id",
    "userId": "customer-id",
    "status": "PAID",
    "customer": { "name": "...", "address": "...", "city": "Casablanca" }
  }
}
```

Le producer doit déclarer les files comme le consumer (`msoa.shipping.prepare.v1.dead` durable, puis `msoa.shipping.prepare.v1` durable avec `deadLetterExchange: ""` et `deadLetterRoutingKey: "msoa.shipping.prepare.v1.dead"`), publier avec `persistent: true` et attendre la confirmation du broker.

### Tester

```powershell
docker compose up -d postgres rabbitmq
npm start
npm run publish:test order-101 user-1       # simule le producer
npm test                                    # test automatique
```

Interface RabbitMQ : http://localhost:15673 avec `docker compose` (utilisateur `lab4`, mot de passe `lab4-local`).

Tests manuels : (1) Shipping arrêté, publier, vérifier `Ready=1` dans l'interface, démarrer Shipping, la file se vide ; (2) même `orderId` publié deux fois, une seule expédition ; (3) `INVALID=1 npm run publish:test`, le message arrive dans `msoa.shipping.prepare.v1.dead`.

`npm test` automatise ces vérifications : file retenue pendant l'arrêt, expédition `PREPARING` unique, doublon et commande annulée sans nouvelle expédition, message invalide en file `.dead`, messages acquittés.

## Lab 6 : Docker

`Dockerfile` : image du service seul. `compose.yaml` : Shipping + PostgreSQL + RabbitMQ à partir de l'image `med25amine/shipping-service:3.1`. Détails dans `docs/LAB6.md`.

## Lab 7 : Kubernetes, NGINX, Canary

Manifestes dans `k8s/` : `deployment.yaml` (3 réplicas), `service.yaml`, `nginx-deployment.yaml`, `nginx-service.yaml`, `nginx.conf` (répartition de charge), `canary/` (version v2 et configuration canary).

## Lab 8 : PostgreSQL

- Couche d'accès aux données : `backend/services/shipping/repository.mjs` (pool `pg`, verrous consultatifs par commande pour garder `prepare`, `cancel` et `advance` idempotents).
- Tables : `shipments` et `cancelled_orders`, créées au démarrage (`initSchema`).
- Migration depuis SQLite : `npm run migrate -- <chemin/shipping.db>` (rejouable).
- Kubernetes : `k8s/db/` (Deployment `postgres`, PVC `postgres-pvc`, Service `postgres-service`).

### Secrets Kubernetes (non versionnés)

Les trois Secrets sont à créer avant `kubectl apply` :

```powershell
kubectl create secret generic shipping-db-secret `
  --from-literal=DB_USER=postgres `
  --from-literal=DB_PASSWORD=<mot_de_passe> `
  --from-literal=DB_NAME=shipping
kubectl create secret generic shipping-app-secret `
  --from-literal=INTERNAL_KEY=<cle_32_caracteres_minimum>
kubectl create secret generic rabbitmq-auth `
  --from-literal=username=lab4 `
  --from-literal=password=lab4-local `
  --from-literal=url=amqp://lab4:lab4-local@rabbitmq-service:5672
```

### Déploiement

```powershell
kubectl apply -f k8s/db/
kubectl apply -f k8s/rabbitmq-pvc.yaml -f k8s/rabbitmq-service.yaml -f k8s/rabbitmq-deployment.yaml
kubectl apply -f k8s/deployment.yaml -f k8s/service.yaml
```

## Lab 9 : mise à l'échelle (HPA)

`k8s/hpa.yaml` : HorizontalPodAutoscaler sur le CPU (cible 70 %), de 1 à 6 réplicas. Le Deployment demande `cpu: 200m` par pod (limite 500m). Observé sur le cluster : charge faible, 3 pods puis 1 pod ; charge forte, 3 pods puis 4 pods.
