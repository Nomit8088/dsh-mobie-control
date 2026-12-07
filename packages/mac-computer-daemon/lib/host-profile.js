/**
 * Collects sanitized MacHostProfile (docs/bot/mac-computer.md §5.3).
 * Exposes only "/" and external "/Volumes/*" mounts, redacts sensitive apps
 * to "<protected>", omits blacklisted windows, and probes only whitelisted CLIs.
 */
import { execFile } from "node:child_process";
import { access, constants, readdir } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
const CLI_WHITELIST = [
    "git",
    "node",
    "pnpm",
    "npm",
    "python3",
    "brew",
    "docker",
    "colima",
    "tailscale",
    "gh",
    "swift",
    "xcodebuild",
    "ffmpeg",
    "jq",
    "curl",
];
const CLI_SEARCH_DIRS = [
    "/Volumes/EXT-1TB/toolchain/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
];
const MAX_INSTALLED_APPS = 80;
const MAX_WINDOW_TITLE_CHARS = 120;
async function safeExecStdout(bin, args, timeoutMs = 2_500) {
    try {
        const { stdout } = await execFileAsync(bin, [...args], {
            timeout: timeoutMs,
            maxBuffer: 256 * 1024,
            encoding: "utf8",
        });
        return stdout.trim();
    }
    catch {
        return "";
    }
}
function round1(value) {
    return Math.round(value * 10) / 10;
}
export function parseDfOutput(stdout) {
    const disks = [];
    const seen = new Set();
    const lines = stdout.split(/\r?\n/u);
    for (let i = 1; i < lines.length; i += 1) {
        const line = lines[i]?.trim();
        if (!line)
            continue;
        // POSIX `df -kP`: Filesystem 1024-blocks Used Available Capacity Mounted on
        const match = /^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+(.+)$/u.exec(line);
        if (!match)
            continue;
        const totalKb = Number(match[1]);
        const availKb = Number(match[3]);
        const mountPoint = match[4].trim();
        // Only expose root "/" and top-level mounted external volumes "/Volumes/<Name>".
        const isRoot = mountPoint === "/";
        const isExternalVolume = /^\/Volumes\/[^/]+$/u.test(mountPoint) && !mountPoint.includes(".timemachine");
        if (!isRoot && !isExternalVolume)
            continue;
        if (seen.has(mountPoint))
            continue;
        seen.add(mountPoint);
        disks.push({
            mountPoint,
            totalGb: round1(totalKb / (1024 * 1024)),
            freeGb: round1(availKb / (1024 * 1024)),
        });
    }
    return disks;
}
export function parseVmStatFreeGb(stdout) {
    if (!stdout)
        return null;
    const pageSizeMatch = /page size of (\d+) bytes/iu.exec(stdout);
    const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16_384;
    if (!Number.isFinite(pageSize) || pageSize <= 0)
        return null;
    const readPages = (label) => {
        const re = new RegExp(`^${label}:\\s+(\\d+)\\.$`, "imu");
        const m = re.exec(stdout);
        return m ? Number(m[1]) : 0;
    };
    const availablePages = readPages("Pages free")
        + readPages("Pages inactive")
        + readPages("Pages speculative")
        + readPages("Pages purgeable");
    if (availablePages <= 0)
        return null;
    return round1((availablePages * pageSize) / (1024 ** 3));
}
async function listInstalledApps() {
    const dirs = ["/Applications", "/System/Applications"];
    const names = new Set();
    for (const dir of dirs) {
        try {
            const entries = await readdir(dir);
            for (const entry of entries) {
                if (!entry.endsWith(".app"))
                    continue;
                names.add(entry.slice(0, -4));
            }
        }
        catch {
            // Directory unreadable or absent.
        }
    }
    return [...names].sort((a, b) => a.localeCompare(b)).slice(0, MAX_INSTALLED_APPS);
}
async function probeAvailableClis() {
    const pathDirs = [
        ...CLI_SEARCH_DIRS,
        ...(process.env.PATH ?? "").split(":").filter((d) => d.startsWith("/")),
    ];
    const uniqueDirs = [...new Set(pathDirs)];
    const found = [];
    for (const cli of CLI_WHITELIST) {
        for (const dir of uniqueDirs) {
            try {
                await access(join(dir, cli), constants.X_OK);
                found.push(cli);
                break;
            }
            catch {
                // Not in this dir.
            }
        }
    }
    return found;
}
export async function collectMacHostProfile(options) {
    const [productVersion, buildVersion, chipRaw, vmStatRaw, dfRaw, installedApps, availableClis] = await Promise.all([
        safeExecStdout("/usr/bin/sw_vers", ["-productVersion"]),
        safeExecStdout("/usr/bin/sw_vers", ["-buildVersion"]),
        safeExecStdout("/usr/sbin/sysctl", ["-n", "machdep.cpu.brand_string"]),
        safeExecStdout("/usr/bin/vm_stat", []),
        safeExecStdout("/bin/df", ["-kP"]),
        listInstalledApps(),
        probeAvailableClis(),
    ]);
    const osVersion = productVersion
        ? (buildVersion ? `macOS ${productVersion} (${buildVersion})` : `macOS ${productVersion}`)
        : `darwin ${process.platform}`;
    const chip = chipRaw || cpus()[0]?.model || process.arch;
    const cpuCores = cpus().length;
    const memoryGb = round1(totalmem() / (1024 ** 3));
    const memoryFreeGb = parseVmStatFreeGb(vmStatRaw) ?? round1(freemem() / (1024 ** 3));
    const disks = parseDfOutput(dfRaw);
    const st = options.helperStatus;
    const fallbackW = options.fallbackDisplay?.width ?? 1280;
    const fallbackH = options.fallbackDisplay?.height ?? 800;
    let frontmostApp = null;
    if (st?.frontmostApp) {
        const frontMatch = options.sensitiveAppPolicy.matchApp({
            bundleId: st.frontmostApp.bundleId,
            appName: st.frontmostApp.name,
        });
        frontmostApp = frontMatch.blocked ? "<protected>" : (st.frontmostApp.name || st.frontmostApp.bundleId || null);
    }
    const botDisplayWindows = [];
    for (const win of st?.botDisplayWindows ?? []) {
        const match = options.sensitiveAppPolicy.matchApp({
            bundleId: win.bundleId,
            appName: win.app,
            title: win.title,
        });
        if (match.blocked)
            continue; // Omit blacklisted app windows completely.
        botDisplayWindows.push({
            app: win.app || win.bundleId || "Unknown",
            title: win.title.slice(0, MAX_WINDOW_TITLE_CHARS),
        });
    }
    return {
        collectedAt: Date.now(),
        osVersion,
        chip,
        cpuCores,
        memoryGb,
        memoryFreeGb,
        disks,
        display: st
            ? {
                width: st.display.width,
                height: st.display.height,
                scale: st.display.scale,
                virtualReady: st.display.virtualReady,
                screenLocked: st.screenLocked,
            }
            : {
                width: fallbackW,
                height: fallbackH,
                scale: 1,
                virtualReady: false,
                screenLocked: false,
            },
        tcc: st
            ? st.tcc
            : { screenCapture: false, accessibility: false, postEvent: false },
        frontmostApp,
        botDisplayWindows,
        installedApps,
        availableClis,
    };
}
