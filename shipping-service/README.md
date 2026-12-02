# Shipping Service (port 8086)

Node.js 24 + SQLite (`node:sqlite`, base `backend/data/shipping.sqlite` créée automatiquement). Aucune dépendance npm. Responsable : Karany Mohamed Amine.

## Lancement

```powershell
cd shipping-service
cp .env.example .env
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

## Dépendances

Les routes `/api/shipments*` exigent que Auth (8081) et Orders (8084) soient disponibles : il n'y a pas de mode simulé pour Orders. Les endpoints internes ne dépendent de personne.
