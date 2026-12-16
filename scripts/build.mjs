import { mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (!process.versions.bun) {
    throw new Error("Run the build script with Bun: bun run build");
}

mkdirSync("dist", { recursive: true });
const executable = process.platform === "win32" ? "dist/ai-cli-agent.exe" : "dist/ai-cli-agent";
const target = process.platform === "win32" ? ["--target=bun-windows-x64"] : [];
const result = spawnSync(
    process.execPath,
    ["build", "./index.ts", "--compile", ...target, "--outfile", executable],
    { stdio: "inherit" },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exitCode = result.status ?? 1;
