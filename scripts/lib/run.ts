/** Runs a script's main function, prints what went wrong in one line. (Apart, so that a script for a self-hosted site loads nothing of AWS.) */
export function run(main: () => Promise<number | void>): void {
  main().then(
    (code) => process.exit(code ?? 0),
    (e: unknown) => {
      console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
