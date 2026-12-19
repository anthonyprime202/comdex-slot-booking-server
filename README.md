# Elysia with Bun runtime

## Getting Started
To get started with this template, simply paste this command into your terminal:
```bash
bun create elysia ./elysia-example
```

## Development
To start the development server run:
```bash
bun run dev
```

Open http://localhost:3000/ with your browser to see the result.

## Source layout

Administrative API setup, endpoint contracts, migrations and tests: [docs/admin-api.md](docs/admin-api.md).

Public checkout estimate contract: [docs/public-api.md](docs/public-api.md).

Render and Vercel configuration: [docs/deployment.md](docs/deployment.md).

- `src/index.ts`: server startup and error handling
- `src/http/`: routes and request schemas
- `src/checkout/`: availability, quotes, and discounts
- `src/orders/`: order handlers and reservations
- `src/payments/`: payment handlers, reconciliation, and Razorpay client
- `src/booking/`: slot generation and selection validation
- `src/business/`: business lookup and GSTIN validation
- `src/db/`: database client and Drizzle schema
- `src/config/`: environment helpers
- `src/shared/`: domain types, constants, and API errors
