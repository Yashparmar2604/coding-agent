import { select, isCancel } from "@clack/prompts"
import chalk from "chalk"
import { runCliMode } from "../modes/cli";
import { createBanner } from "./banner";

const SHADOW = chalk.hex('#5b4d9e');
const FACE = chalk.hex('#e8dcf8').bold;

function printBannerWithShadow(ascii: string) {
    const bannerLines = ascii.replace(/\s+$/, '').split('\n');
    const maxLen = Math.max(...bannerLines.map((l) => l.length), 0);
    const rowWidth = maxLen + 2;

    for (const line of bannerLines) {
        console.log(SHADOW(('  ' + line).padEnd(rowWidth)));
    }
    process.stdout.write(`\x1b[${bannerLines.length}A`);
    for (const line of bannerLines) {
        console.log(FACE(line.padEnd(rowWidth)));
    }
    console.log();
}

export async function runWakeup() {
    printBannerWithShadow(createBanner());

    const mode = await select({
        message: "Select a mode",
        options: [
            { value: "cli", label: "Chat Mode" },
            { value: "exit", label: "Exit" }
        ],
    });

    if (isCancel(mode) || mode === "exit") {
        console.log(chalk.dim('\n Goodbye. \n'));
        return;
    }

    if (mode === "cli") {
        await runCliMode();
    }
}