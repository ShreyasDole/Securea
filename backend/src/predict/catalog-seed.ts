// Registers the product-catalog seed so every migrate() (server start, npm run db:migrate, npm run load) upserts
// app.product_catalog from predict/catalog.ts. Kept separate so catalog.ts stays free of side effects.
import { registerSeeder } from "../db/migrate.js";
import { seedCatalog } from "./catalog.js";

registerSeeder("product_catalog", async () => {
  await seedCatalog();
});
