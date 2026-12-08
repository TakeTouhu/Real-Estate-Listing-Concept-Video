import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { get, request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { googleCloudStorageClient } from "../../packages/storage/src/google-cloud-storage/client";
import {
  metadataAccountIs,
  metadataTokenFacts,
} from "../../packages/storage/src/google-cloud-storage/access-token";

/**
 * The production-mode job's metadata stand-in, run as the job runs it, on a
 * port of this machine: the token's facts and the account the first-deployment
 * probe asks of it (PT-11a4b).
 */

const SCRIPT = join(__dirname, "metadata-server.mjs");
const ACCOUNT = "/computeMetadata/v1/instance/service-accounts/default";
const hex = randomBytes(16).toString("hex");
let origin: string;
const log: string[] = [];
let stop: () => void = () => undefined;

/** Whether anything answered at the origin's root. */
const reached = (): Promise<boolean> =>
  new Promise((resolve) => {
    get(`${origin}/`, (answer) => {
      answer.resume();
      resolve(true);
    }).on("error", () => resolve(false));
  });

beforeAll(async () => {
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const { port } = free.address() as AddressInfo;
  await new Promise<void>((resolve) => free.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SCRIPT], {
    env: { PATH: process.env.PATH, RD11_METADATA_TOKEN: hex, METADATA_PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  child.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString("utf8")));
  stop = () => child.kill();
  // Bounded by the number of tries: each is refused at once until the stand-in listens.
  for (let tries = 0; tries < 10_000 && child.exitCode === null; tries += 1) if (await reached()) return;
  throw new Error("The metadata stand-in did not answer");
});

afterAll(() => stop());

/** One request's status, its flavor header and its body. */
function asked(path: string, flavor: string | null): Promise<readonly [number, unknown, string]> {
  return new Promise((resolve, reject) => {
    const headers = flavor === null ? {} : { "metadata-flavor": flavor };
    request(`${origin}${path}`, { headers }, (answer) => {
      let body = "";
      answer.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      answer.on("end", () => resolve([answer.statusCode ?? 0, answer.headers["metadata-flavor"], body]));
    })
      .on("error", reject)
      .end();
  });
}

describe("the metadata stand-in", () => {
  it("answers the token and the email asked with Google's flavor, and nothing else", async () => {
    const http = googleCloudStorageClient();
    expect(await metadataTokenFacts(http, origin)).toEqual({ expiresInSeconds: 3600, scopes: null });
    expect(await metadataAccountIs(http, origin, "vtv-web-run")).toBe(true);
    expect(await asked(`${ACCOUNT}/email`, "Google")).toEqual([200, "Google", "vtv-web-run@rd11.test"]);
    for (const [path, flavor] of [
      [`${ACCOUNT}/email`, null],
      [`${ACCOUNT}/email`, "google"],
      [`${ACCOUNT}/scopes`, "Google"],
      [`${ACCOUNT}/email/`, "Google"],
    ] as const) {
      expect(await asked(path, flavor)).toEqual([404, undefined, "Not found\n"]);
    }
    const lines = log.join("").split("\n").filter((line) => line !== "");
    expect(lines.filter((line) => line.includes(`"path":"${ACCOUNT}`))).toEqual([
      `{"path":"${ACCOUNT}/token","flavor":"Google","authorization":false}`,
      `{"path":"${ACCOUNT}/scopes","flavor":"Google","authorization":false}`,
      `{"path":"${ACCOUNT}/email","flavor":"Google","authorization":false}`,
      `{"path":"${ACCOUNT}/email","flavor":"Google","authorization":false}`,
      `{"path":"${ACCOUNT}/email","flavor":null,"authorization":false}`,
      `{"path":"${ACCOUNT}/email","flavor":"other","authorization":false}`,
      `{"path":"${ACCOUNT}/scopes","flavor":"Google","authorization":false}`,
      `{"path":"${ACCOUNT}/email/","flavor":"Google","authorization":false}`,
    ]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`${hex}|@`));
  });
});
