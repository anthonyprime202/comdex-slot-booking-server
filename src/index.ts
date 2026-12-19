import { app } from "./app";
app.listen({ hostname: "0.0.0.0", port: Number(Bun.env.PORT ?? 3000) });
console.log(`Elysia is running at ${app.server?.hostname}:${app.server?.port}`);
