/* global console, process */
import { createServer } from "node:https";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { URL } from "node:url";

const [certificate, key, mode] = process.argv.slice(2);
if (!certificate || !key) {
  throw new Error(
    "Usage: node serve-update.mjs localhost.pem localhost-key.pem [tamper|wrong-signature|missing-signature|wrong-version|unsupported|current]",
  );
}
const tlsCertificate = readFileSync(certificate);
const x509 = new X509Certificate(tlsCertificate);
if (
  !x509.checkHost("localhost", { subject: "never" }) ||
  !x509.keyUsage?.includes("1.3.6.1.5.5.7.3.1")
) {
  throw new Error(
    "QA HTTPS certificate needs localhost SAN and serverAuth EKU (required by macOS native TLS). Back up the old files and run node create-update-certificate.mjs.",
  );
}
if (
  Date.now() < Date.parse(x509.validFrom) ||
  Date.now() >= Date.parse(x509.validTo)
) {
  throw new Error(
    "QA HTTPS certificate is not valid now. Generate a new local QA pair.",
  );
}
const read = (name) => readFileSync(new URL(name, import.meta.url));
const manifest = JSON.parse(read("latest.json"));
if (mode === "current") manifest.version = "0.2.1";
if (mode === "wrong-version") manifest.version = "0.2.3";
if (mode === "unsupported") manifest.platforms = {};
for (const item of Object.values(manifest.platforms)) {
  if (mode === "wrong-signature") item.signature = "aW52YWxpZA==";
  if (mode === "missing-signature") delete item.signature;
}
createServer(
  { cert: tlsCertificate, key: readFileSync(key) },
  (request, response) => {
    try {
      if (request.url === "/latest.json") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(manifest));
      } else if (["/update.exe", "/update.app.tar.gz"].includes(request.url)) {
        const bytes = read(request.url.slice(1));
        if (mode === "tamper") bytes[bytes.length - 1] ^= 255;
        response.setHeader("Content-Type", "application/octet-stream");
        response.setHeader("Content-Length", bytes.length);
        response.end(bytes);
      } else {
        response.writeHead(404).end();
      }
    } catch {
      response.writeHead(404).end();
    }
  },
).listen(18443, "127.0.0.1", () =>
  console.log("Updater fixture listening on https://localhost:18443/"),
);
