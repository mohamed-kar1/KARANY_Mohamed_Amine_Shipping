# Shipping | LAB 2 MSOA

Responsabilité attribuée dans le groupe : **Karany Mohamed Amine**.

Preparation, suivi et progression des expeditions.

## Démarrer

Prérequis : Node.js 24 ou plus recent. Le service utilise HTTP natif et SQLite via node:sqlite, sans dépendance npm de production.

Depuis ce dossier :

~~~sh
cp .env.example .env
npm start
~~~

Dans les six fichiers .env, remplacer INTERNAL_KEY par une même clé aléatoire d'au moins 32 caracteres. La valeur fournie est uniquement un exemple pour le TP. Les services peuvent fonctionner dans des terminaux differents.

Vérification du processus :

~~~sh
curl http://127.0.0.1:8086/health
~~~

Le fichier SQLite de ce service est cree dans backend/data. Les bases locales et les sessions existantes du projet de groupe ne sont pas incluses.

## Dépendances et contrat

Dépendances pour les parcours métier : Auth, Orders

Chaque adresse peut etre adaptee dans .env avec AUTH_URL, CATALOG_URL, INVENTORY_URL, ORDERS_URL, PAYMENTS_URL ou SHIPPING_URL. Tous les serveurs doivent utiliser la même INTERNAL_KEY. Voir [les routes et règles d'accès](docs/API.md).

Le service demarre et expose /health independamment. Les parcours qui appellent une autre API exigent que cette API soit disponible. Les paiements et expeditions de ce TP sont simulés.

## Contenu de cette partie

- backend/services/shipping/ : code du service attribue.
- backend/shared/runtime.mjs : infrastructure commune HTTP, SQLite et appels REST, recopiee pour permettre un lancement indépendant.

Le fichier runtime.mjs est commun au groupe. Cette répartition exprime les responsabilites attribuées ; elle ne prétend pas reconstituer un historique de contributions individuelles.

## Provenance et limites

Extraction du livrable LAB2_MSOA/application. Le frontend du professeur n'est pas inclus dans cette partie individuelle. Le depot de reference du frontend est https://github.com/ZOUHEIRBN/MSOA-E-com-Demo, commit baee7d79828a4883c8c7158e41ac4b1a878bf12a.

Prototype de cours : une instance par service et bases SQLite distinctes. Pas de paiement réel, pas de broker, pas de transaction distribuee ni de reprise automatique apres toute panne.

## Lab 4 : communication asynchrone (RabbitMQ)

Shipping est le **consumer** de la queue `shipping_requests` (scenario 2 : traitement fiable en arriere-plan). Le producer est cote Orders/Payments.

- Code : `backend/services/shipping/consumer.mjs` (consumer) et `index.mjs` (integration, fonction `prepareShipment` partagee avec la route REST interne `/prepare`, qui est conservee).
- Configuration : queue durable, non exclusive, sans auto-delete ; ACK manuel apres creation de l'expedition ; `prefetch(1)`.
- Idempotence : une commande ayant deja une expedition est ignoree (redelivery sans doublon).
- Message invalide : copie dans `shipping_requests.dead` puis ACK. Erreur temporaire : `nack` avec requeue.
- Shipping demarre et reste utilisable en REST meme si RabbitMQ est absent (reconnexion automatique toutes les 5 s).

### Contrat du message (a respecter par le producer)

~~~json
{
  "messageId": "msg-001",
  "type": "ShipmentRequested",
  "orderId": "<id commande>",
  "userId": "<id utilisateur>",
  "address": { "name": "...", "address": "...", "city": "..." },
  "occurredAt": "2026-11-25T10:00:00Z"
}
~~~

Le producer doit : `assertQueue("shipping_requests", {durable:true})`, publier avec `persistent:true` sur l'exchange par defaut (`""`), routing key `shipping_requests`, idealement avec publisher confirms.

### Lancer et tester

~~~sh
npm install
# RabbitMQ doit tourner sur localhost:5672 (RABBITMQ_URL pour changer)
npm start
node scripts/publish-test.mjs order-101 user-1     # simule le producer
~~~

Tests : (1) Shipping arrete, publier, verifier `Ready=1` dans http://localhost:15672, demarrer Shipping, la queue se vide ; (2) meme orderId publie deux fois, une seule expedition ; (3) message invalide, il arrive dans `shipping_requests.dead`.
