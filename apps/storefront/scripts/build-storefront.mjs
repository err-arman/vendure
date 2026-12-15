import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";

const SECRET_FILE = process.env.STOREFRONT_BUILD_ENV_FILE || "/run/secrets/storefront_build_env";
const REQUIRED_KEYS = [
  "VENDURE_SHOP_API_URL",
  "VENDURE_CHANNEL_TOKEN",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_SITE_NAME",
  "NEXT_PUBLIC_WHATSAPP_NUMBER",
];
const OPTIONAL_KEYS = [
  "VENDURE_AUTH_TOKEN_HEADER",
  "VENDURE_CHANNEL_TOKEN_HEADER",
  "NEXT_PUBLIC_VENDURE_SHOP_API_URL",
  "NEXT_PUBLIC_VENDURE_CHANNEL_TOKEN",
];
const ALLOWED_KEYS = new Set([
  ...REQUIRED_KEYS,
  ...OPTIONAL_KEYS,
  "STOREFRONT_BUILD_API_MODE",
]);

function fail(message) {
  console.error(`storefront build: ${message}`);
  process.exit(1);
}

function parseSecretFile(file) {
  if (!fs.existsSync(file)) {
    fail(
      `Build env secret file is missing. Provide KEY=VALUE lines via the BuildKit secret id storefront_build_env.`,
    );
  }

  const values = {};
  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      fail("Invalid line in build env secret file (expected KEY=VALUE).");
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1);
    if (!/^[A-Z0-9_]+$/.test(key)) {
      fail(`Invalid key name in build env secret file: ${key}`);
    }
    if (!ALLOWED_KEYS.has(key)) {
      fail(`Unexpected key in build env secret file: ${key}`);
    }
    if (value.includes("\0")) {
      fail(`Invalid value for ${key} in build env secret file.`);
    }
    values[key] = value;
  }

  for (const key of REQUIRED_KEYS) {
    if (!values[key]) {
      fail(`Missing required key in build env secret file: ${key}`);
    }
  }

  for (const key of ["VENDURE_SHOP_API_URL", "NEXT_PUBLIC_SITE_URL"]) {
    let url;
    try {
      url = new URL(values[key]);
    } catch {
      fail(`Invalid URL in build env key: ${key}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      fail(`Build env key ${key} must use http or https.`);
    }
  }

  const mode = values.STOREFRONT_BUILD_API_MODE || "real";
  if (mode !== "real" && mode !== "stub") {
    fail("STOREFRONT_BUILD_API_MODE must be real or stub.");
  }
  delete values.STOREFRONT_BUILD_API_MODE;

  return { values, mode };
}

function startStubShopApi(values) {
  const apiUrl = new URL(values.VENDURE_SHOP_API_URL);
  if (
    apiUrl.protocol !== "http:" ||
    (apiUrl.hostname !== "127.0.0.1" && apiUrl.hostname !== "localhost")
  ) {
    fail("Stub build mode requires a loopback http VENDURE_SHOP_API_URL.");
  }

  const responses = {
    GetActiveChannel: {
      activeChannel: {
        id: "ci-channel",
        code: values.VENDURE_CHANNEL_TOKEN,
        defaultLanguageCode: "en",
        availableLanguageCodes: ["en", "bn"],
        defaultCurrencyCode: "USD",
        availableCurrencyCodes: ["USD"],
      },
    },
    GetAvailableCountries: {
      availableCountries: [{ id: "ci-country", code: "BD", name: "Bangladesh" }],
    },
    GetTopCollections: {
      collections: {
        items: [{ id: "ci-collection", name: "Coffee", slug: "coffee" }],
      },
    },
  };

  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== apiUrl.pathname) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ errors: [{ message: "Not found" }] }));
      return;
    }

    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      let query = "";
      try {
        const payload = JSON.parse(body);
        query = typeof payload.query === "string" ? payload.query : "";
      } catch {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ errors: [{ message: "Invalid JSON" }] }));
        return;
      }

      const operation = Object.keys(responses).find((name) =>
        query.includes(`query ${name}`),
      );
      response.writeHead(operation ? 200 : 400, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify(
          operation
            ? { data: responses[operation] }
            : {
                errors: [
                  {
                    message:
                      "Unknown build-time query in stub mode; extend the CI stub with the new query.",
                  },
                ],
              },
        ),
      );
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(apiUrl.port || 80), apiUrl.hostname, () => {
      resolve(server);
    });
  });
}

async function main() {
  const { values, mode } = parseSecretFile(SECRET_FILE);
  const env = { ...process.env, ...values, CI: "true" };

  let stubServer;
  if (mode === "stub") {
    stubServer = await startStubShopApi(values);
  }

  const child = spawn("bun", ["run", "build"], {
    env,
    stdio: "inherit",
  });

  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`next build terminated by signal ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  }).finally(() => {
    if (stubServer) {
      stubServer.close();
    }
  });

  process.exit(exitCode);
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : "unknown build error");
});
