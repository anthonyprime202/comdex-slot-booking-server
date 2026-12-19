import { app } from "./app";
app.listen(Bun.env.PORT ?? 3000);
console.log(`Elysia is running at ${app.server?.hostname}:${app.server?.port}`);
