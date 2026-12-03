import process from "node:process";

const stages = new Set([
  "unknown", "setup", "auth", "session-revocation", "session-refresh", "probe",
  "game-import", "review", "publish", "launch", "restore", "input", "checkpoint",
  "sync", "assets", "synthesis", "monitor", "cleanup",
]);
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const outcomes = new Set(["PASSED", "FAILED", "ERROR"]);

// Deliberately omit errors, URLs, headers, parameters, bodies and arbitrary fields.
// Playwright errors may include request cookies in both message and stack.
export function acceptanceDiagnostic(context = {}) {
  const record = {stage: stages.has(context.stage) ? context.stage : "unknown"};
  if (methods.has(context.method)) {record.method = context.method;}
  if ((Number.isInteger(context.status) && context.status >= 100 && context.status <= 599) ||
      outcomes.has(context.status)) {record.status = context.status;}
  else {record.status = "ERROR";}
  return record;
}

export function reportAcceptanceFailure(_error, context, write = console.error) {
  const record = acceptanceDiagnostic(context);
  write(JSON.stringify(record));
  return record;
}

let installed = false;
// A final guard for standalone private harnesses. Expected failures should still
// be caught in their own try/finally so browsers and fixture servers close first.
export function installAcceptanceDiagnostics(context = {stage: "probe"}) {
  if (installed) {return;}
  installed = true;
  const fail = error => {
    reportAcceptanceFailure(error, context);
    process.exit(1);
  };
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
}
