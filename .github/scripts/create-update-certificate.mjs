/* global console, process */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Local QA TLS only. Never installs a CA or changes system trust settings.
const directory = resolve(process.argv[2] || ".");
const certificate = join(directory, "localhost.pem");
const key = join(directory, "localhost-key.pem");
if (existsSync(certificate) || existsSync(key)) {
  throw new Error(
    "QA certificate files already exist. Back them up before generating a new pair.",
  );
}
const temporary = mkdtempSync(join(tmpdir(), "pochta-qa-tls-"));
try {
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
      join(temporary, "key.pem"),
      "-out",
      join(temporary, "cert.pem"),
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign",
      "-addext",
      "extendedKeyUsage=serverAuth",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  copyFileSync(join(temporary, "key.pem"), key, constants.COPYFILE_EXCL);
  chmodSync(key, 0o600);
  copyFileSync(
    join(temporary, "cert.pem"),
    certificate,
    constants.COPYFILE_EXCL,
  );
  console.log(
    "Created seven-day localhost QA certificate with serverAuth EKU. System trust is unchanged.",
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
