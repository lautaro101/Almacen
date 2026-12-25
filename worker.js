import { login } from "./functions/api/auth.js";
import { onRequest as sync } from "./functions/api/sync.js";
import { push, revisar, recordatorios } from "./functions/api/push.js";
export default {
  scheduled(evento, env, ctx) { ctx.waitUntil(revisar(env, evento.scheduledTime)); },
  async fetch(request, env, ctx) {
    try { return await this.atender(request, env, ctx); }
    catch (e) {
      console.log(e.message);
      const error = /no such table/i.test(e.message) ? "Faltan las tablas: corré el comando del schema.sql" : "Error del servidor: " + e.message;
      return new Response(JSON.stringify({ error }), { status: 500, headers: { "content-type": "application/json" } });
    }
  },
  atender(request, env, ctx) {
    const p = new URL(request.url).pathname;
    if (p === "/api/recordatorios") return recordatorios(request, env);
    if (p === "/api/push") return push(request, env);
    if (p === "/api/login") return login(request, env);
    return p === "/api/sync" ? sync({ request, env, ctx }) : env.ASSETS.fetch(request);
  }
};
