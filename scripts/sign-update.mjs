import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
);
const config = JSON.parse(
  readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"),
);
const [win, secret] = process.argv.slice(2);
if (!win || (!secret && !process.env.TAURI_SIGNING_PRIVATE_KEY) || version !== config.version)
  throw Error(
    "Expected matching versions and arguments: windows-installer [signing-key] or TAURI_SIGNING_PRIVATE_KEY",
  );
const dir = resolve(win, ".."),
  name = basename(win);
const setup = `CodexSkin-${version}-windows-x64-setup`;
if (
  name !== `${setup}.exe` &&
  !(name.startsWith(setup) && /^-\d{8}-\d{6}\.exe$/.test(name.slice(setup.length)))
)
  throw Error("Windows package version or name mismatch");
const platforms = {},
  hashes = [];
const keyBytes = Buffer.from(
  Buffer.from(config.plugins.updater.pubkey, "base64")
    .toString()
    .trim()
    .split(/\r?\n/)[1],
  "base64",
);
const key = createPublicKey({
  key: {
    kty: "OKP",
    crv: "Ed25519",
    x: keyBytes.subarray(10).toString("base64url"),
  },
  format: "jwk",
});
const base = `https://github.com/PubbleUp/CodexSkin/releases/download/v${version}/`;
for (const [target, file] of Object.entries({
  "windows-x86_64": name,
  "darwin-aarch64": `CodexSkin-${version}-macos-arm64.app.tar.gz`,
  "darwin-x86_64": `CodexSkin-${version}-macos-x64.app.tar.gz`,
})) {
  const asset = join(dir, file);
  if (statSync(asset).size < 100000) throw Error("Incomplete package");
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/@tauri-apps/cli/tauri.js"),
      "signer",
      "sign",
      ...(secret ? ["-f", resolve(secret)] : []),
      "--app-version",
      version,
      asset,
    ],
    { cwd: root, stdio: "ignore" },
  );
  const signature = readFileSync(asset + ".sig", "utf8").trim();
  const [, packet, comment, global] = Buffer.from(signature, "base64")
    .toString("utf8")
    .trim()
    .split(/\r?\n/);
  const raw = Buffer.from(packet, "base64"),
    sig = raw.subarray(10);
  const text = comment.replace(/^trusted comment: /, "");
  const payload = readFileSync(asset);
  const message =
    raw.toString("ascii", 0, 2) === "ED"
      ? createHash("blake2b512").update(payload).digest()
      : payload;
  if (
    !text.includes(version) ||
    !raw.subarray(2, 10).equals(keyBytes.subarray(2, 10)) ||
    !verify(null, message, key, sig) ||
    !verify(
      null,
      Buffer.concat([sig, Buffer.from(text)]),
      key,
      Buffer.from(global, "base64"),
    )
  )
    throw Error("Invalid signature or version: " + file);
  console.log("Verified " + target + " " + version);
  platforms[target] = { url: base + file, signature };
}
writeFileSync(
  join(dir, "latest.json"),
  JSON.stringify({ version, platforms }, null, 2) + "\n",
);
for (const file of [
  name,
  ...["arm64", "x64"].flatMap((a) =>
    ["dmg", "app.tar.gz"].map(
      (ext) => `CodexSkin-${version}-macos-${a}.${ext}`,
    ),
  ),
  "latest.json",
])
  hashes.push(
    createHash("sha256")
      .update(readFileSync(join(dir, file)))
      .digest("hex") +
      "  " +
      file,
  );
writeFileSync(join(dir, "SHA256SUMS.txt"), hashes.join("\n") + "\n");
