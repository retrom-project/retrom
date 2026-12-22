export function isReleaseMode(mode: string | undefined = process.env.RETROM_MODE): boolean {
  const normalized = mode?.trim().toLowerCase();
  return !normalized || normalized === "release";
}
