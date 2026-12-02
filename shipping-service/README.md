# Shipping Service (port 8086)

Node.js 24 + SQLite (`node:sqlite`, base `backend/data/shipping.sqlite` créée automatiquement). Seule dépendance npm : `amqplib` (Lab 4). Responsable : Karany Mohamed Amine.

## Lancement

```powershell
cd shipping-service
cp .env.example .env
npm install
docker compose -f compose.rabbitmq.yml up -d
npm start
```

Dans `.env`, remplacer `INTERNAL_KEY` par la même clé (32 caractères minimum) que celle des autres services.

Vérification : `curl http://127.0.0.1:8086/health`.

Côté frontend, dans `src/config/backend.js` : `SHIPPING: "rest"` (seule modification du frontend).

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

- Code : `backend/services/shipping/consumer.mjs` (consumer) et `index.mjs` (`prepareShipment`, partagée avec la route interne `/prepare`).
- File durable ; ACK manuel après l'écriture SQLite ; `prefetch(1)`.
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
docker compose -f compose.rabbitmq.yml up -d
npm start
npm run publish:test order-101 user-1       # simule le producer
npm test                                    # test automatique
```

Interface RabbitMQ : http://localhost:15672 (utilisateur `lab4`, mot de passe `lab4-local`).

Tests manuels : (1) Shipping arrêté, publier, vérifier `Ready=1` dans l'interface, démarrer Shipping, la file se vide ; (2) même `orderId` publié deux fois, une seule expédition ; (3) `INVALID=1 npm run publish:test`, le message arrive dans `msoa.shipping.prepare.v1.dead`.

`npm test` automatise ces vérifications : file retenue pendant l'arrêt, expédition `PREPARING` unique, doublon et commande annulée sans nouvelle expédition, message invalide en file `.dead`, messages acquittés.
