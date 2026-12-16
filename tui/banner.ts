import figlet from "figlet";
import standardFont from "figlet/fonts/Standard";

const BANNER_FONT = "Standard";
figlet.parseFont(BANNER_FONT, standardFont);

export function createBanner(): string {
    return figlet.textSync("AI CLI Agent", { font: BANNER_FONT });
}
