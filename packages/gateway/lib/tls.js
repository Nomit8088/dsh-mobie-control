import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (typeof fs.realpathSync.native === "function") {
    const native = fs.realpathSync.native;
    const replacement = function (...args) {
        return native(...args);
    };
    replacement.native = native;
    fs.realpathSync = replacement;
    syncBuiltinESMExports();
}
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { b64urlEncode } from "@dsh-mobile/protocol";
const require = createRequire(import.meta.url);
const selfsignedModule = require("selfsigned");
const generate = selfsignedModule.generate ?? selfsignedModule.default?.generate ?? selfsignedModule;
export function spkiFingerprint(certPem) {
    const certificate = new X509Certificate(certPem);
    const spki = certificate.publicKey.export({ type: "spki", format: "der" });
    const digest = createHash("sha256").update(spki).digest();
    return b64urlEncode(new Uint8Array(digest));
}
export function localIpAddresses() {
    const out = [];
    const interfaces = networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const entry of interfaces[name] ?? []) {
            if (entry.family !== "IPv4" || entry.internal)
                continue;
            out.push(entry.address);
        }
    }
    return out;
}
export async function getOrCreateGatewayTls(dataDir, publicIp) {
    if (!existsSync(dataDir)) {
        mkdirSync(dataDir, { recursive: true });
    }
    const certPath = join(dataDir, "gateway.cert");
    const keyPath = join(dataDir, "gateway.key");
    if (existsSync(certPath) && existsSync(keyPath)) {
        try {
            const certPem = readFileSync(certPath, "utf8");
            const keyPem = readFileSync(keyPath, "utf8");
            const certificate = new X509Certificate(certPem);
            if (Date.parse(certificate.validTo) > Date.now()) {
                return {
                    certPem,
                    keyPem,
                    spkiFingerprint: spkiFingerprint(certPem),
                };
            }
        }
        catch {
            // Regenerate if malformed or expired
        }
    }
    const altNames = [
        { type: 2, value: "localhost" },
        { type: 7, ip: "127.0.0.1" },
    ];
    if (publicIp && !altNames.some((e) => "ip" in e && e.ip === publicIp)) {
        altNames.push({ type: 7, ip: publicIp });
    }
    for (const ip of localIpAddresses()) {
        if (!altNames.some((e) => "ip" in e && e.ip === ip)) {
            altNames.push({ type: 7, ip });
        }
    }
    const now = Date.now();
    const pems = await generate([{ name: "commonName", value: "DSH Mobile Gateway" }], {
        keySize: 2048,
        algorithm: "sha256",
        notBeforeDate: new Date(now - 24 * 60 * 60 * 1000),
        notAfterDate: new Date(now + 10 * 365 * 24 * 60 * 60 * 1000),
        extensions: [
            { name: "basicConstraints", cA: false },
            { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
            { name: "extKeyUsage", serverAuth: true },
            { name: "subjectAltName", altNames },
        ],
    });
    const certPem = pems.cert;
    const keyPem = pems.private;
    const fp = spkiFingerprint(certPem);
    writeFileSync(certPath, certPem, "utf8");
    writeFileSync(keyPath, keyPem, "utf8");
    return { certPem, keyPem, spkiFingerprint: fp };
}
