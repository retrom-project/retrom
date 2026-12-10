export function jsonRecord(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).length <= 64 &&
    Object.keys(value).every(wellFormed) &&
    jsonValue(value, 0)
  );
}
function jsonValue(value: unknown, depth: number): boolean {
  if (depth > 8) {
    return false;
  }
  if (value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "string") {
    return wellFormed(value);
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value);
  }
  if (Array.isArray(value)) {
    return (
      value.length <= 256 && value.every((entry) => jsonValue(entry, depth + 1))
    );
  }
  return (
    record(value) &&
    Object.keys(value).length <= 64 &&
    Object.keys(value).every(wellFormed) &&
    Object.values(value).every((entry) => jsonValue(entry, depth + 1))
  );
}
export function wellFormed(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return false;
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
