export function assertSeedAllowed(environmentName: string): void {
  if (environmentName === "production") {
    throw new Error("The development seed script is disabled in production");
  }
}
