import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";

const generate = new URL("./create-update-certificate.mjs", import.meta.url);
const serve = new URL("./serve-update.mjs", import.meta.url);
const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

test("QA generator includes macOS serverAuth/SAN and refuses to overwrite an existing pair", () => {
  const dir = mkdtempSync(join(tmpdir(), "pochta-qa-cert-test-"));
  try {
    execFileSync(process.execPath, [fileURLToPath(generate), dir]);
    const certPath = join(dir, "localhost.pem");
    const keyPath = join(dir, "localhost-key.pem");
    const cert = new X509Certificate(readFileSync(certPath));
    assert.equal(
      cert.checkHost("localhost", { subject: "never" }),
      "localhost",
    );
    assert.ok(cert.keyUsage.includes("1.3.6.1.5.5.7.3.1"));
    assert.ok(Date.parse(cert.validFrom) <= Date.now());
    assert.ok(Date.parse(cert.validTo) > Date.now());
    if (process.platform !== "win32")
      assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    const before = [hash(certPath), hash(keyPath)];
    const retry = spawnSync(process.execPath, [fileURLToPath(generate), dir], {
      encoding: "utf8",
    });
    assert.notEqual(retry.status, 0);
    assert.match(retry.stderr, /already exist/);
    assert.deepEqual([hash(certPath), hash(keyPath)], before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fixture rejects the old curl-compatible certificate before reading a manifest or listening", () => {
  const dir = mkdtempSync(join(tmpdir(), "pochta-qa-old-cert-test-"));
  try {
    const cert = join(dir, "localhost.pem");
    const key = join(dir, "localhost-key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "7",
        "-keyout",
        key,
        "-out",
        cert,
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost",
        "-addext",
        "basicConstraints=critical,CA:TRUE",
      ],
      { stdio: "ignore" },
    );
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(serve), cert, key],
      {
        encoding: "utf8",
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /serverAuth EKU/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
