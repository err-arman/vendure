import { bootstrapWorker } from "@vendure/core";
import { config } from "./vendure-config";

const WORKER_HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT || 3020);

bootstrapWorker(config)
  .then((worker) => worker.startJobQueue())
  .then((worker) =>
    worker.startHealthCheckServer({
      port: WORKER_HEALTH_PORT,
      hostname: "127.0.0.1",
      route: "/health",
    }),
  )
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
