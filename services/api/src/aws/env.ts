/** Reading the Lambda environment (kept apart so an entry point pulls in only the clients it uses). */
export function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}
