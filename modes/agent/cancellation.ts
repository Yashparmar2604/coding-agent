export function createInterruptController() {
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once("SIGINT", onSigint);
    return {
        signal: controller.signal,
        dispose: () => process.removeListener("SIGINT", onSigint),
    };
}
