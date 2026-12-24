import type { FastifyInstance } from "fastify";
import { getDb } from "../db/client.js";
import { listEndpointActivity } from "../monitor/activity.js";

export async function registerMonitorRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/monitor/endpoints", async (_req, reply) => {
    return reply.send({ data: await listEndpointActivity(getDb(), new Date()) });
  });
}
