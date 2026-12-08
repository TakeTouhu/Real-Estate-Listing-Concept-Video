/**
 * The production-mode job's metadata server (ADR-0178 Decision 4), named
 * `metadata.google.internal` on its internal network. Only two paths, asked
 * with `Metadata-Flavor: Google`, answer `200` with that header: the token
 * path, with this run's token, `rd11-fake-<32 hex>`, and the email path
 * (PT-11a4b, S18), with the web account's name at a stand-in domain; anything
 * else `404`. Each request logs one line: its path, whether the flavor was
 * Google's, whether `Authorization` came; never a header's value. Once it
 * listens it logs `{"listening":true}`, which its test waits for. Node.js
 * built-ins only, run by CI.
 */
import { createServer } from "node:http";
import process from "node:process";

const ACCOUNT_PATH = "/computeMetadata/v1/instance/service-accounts/default";
const TOKEN_PATH = `${ACCOUNT_PATH}/token`;
const EMAIL_PATH = `${ACCOUNT_PATH}/email`;
const EMAIL = "vtv-web-run@rd11.test";
const hex = process.env.RD11_METADATA_TOKEN ?? "";
if (!/^[0-9a-f]{32}$/.test(hex)) {
  process.stderr.write("RD11_METADATA_TOKEN must be 32 lowercase hex characters\n");
  process.exit(1);
}
const body = JSON.stringify({ access_token: `rd11-fake-${hex}`, expires_in: 3600, token_type: "Bearer" });

const server = createServer((request, answer) => {
  // The target as sent, up to any query: no parse that could throw on an odd target.
  const path = (request.url ?? "/").split("?")[0];
  const sent = request.headers["metadata-flavor"];
  const flavor = sent === undefined ? null : sent === "Google" ? "Google" : "other";
  const authorization = request.headers.authorization !== undefined;
  process.stdout.write(`${JSON.stringify({ path, flavor, authorization })}\n`);
  request.resume();
  if (request.method === "GET" && path === TOKEN_PATH && flavor === "Google") {
    answer.writeHead(200, { "Metadata-Flavor": "Google", "Content-Type": "application/json" }).end(body);
  } else if (request.method === "GET" && path === EMAIL_PATH && flavor === "Google") {
    answer.writeHead(200, { "Metadata-Flavor": "Google", "Content-Type": "application/text" }).end(EMAIL);
  } else {
    answer.writeHead(404, { "Content-Type": "text/plain" }).end("Not found\n");
  }
});
server.listen(Number(process.env.METADATA_PORT ?? "80"), "0.0.0.0", () => {
  process.stdout.write(`${JSON.stringify({ listening: true })}\n`);
});
