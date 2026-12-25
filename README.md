# Almacén de piezas (Cloudflare Workers + D1, plan gratuito)

1. `npx wrangler login`
2. `npx wrangler d1 create almacen` y pegá el `database_id` en `wrangler.jsonc` (si ya la creaste, usá ese mismo).
3. `npx wrangler d1 execute almacen --remote --file=schema.sql`
4. `npx wrangler deploy`
5. `npx wrangler secret put CODIGO_ALTA` y poné un código largo: es el «código del taller».

Cada compañero abre la dirección, toca «Crear cuenta» y usa ese código. Todos ven el mismo stock.

Carga masiva: en «Piezas», «Pegar desde Excel», columnas: código, descripción, ubicación, stock, mínimo
