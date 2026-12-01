import { channel } from "node:diagnostics_channel";
import { afterAll } from "vitest";

declare const TEST_DATA_SERVER: string;

const fixtureOrigin = new URL(TEST_DATA_SERVER).origin;
const requestErrors = channel("undici:request:error");

function logFixtureSocketError(message: unknown) {
  if (
    typeof message !== "object" ||
    message === null ||
    !("request" in message) ||
    !("error" in message)
  ) {
    return;
  }
  const { request, error } = message;
  if (
    typeof request !== "object" ||
    request === null ||
    !("origin" in request) ||
    request.origin !== fixtureOrigin ||
    !(error instanceof Error)
  ) {
    return;
  }
  const errors: unknown[] =
    error instanceof AggregateError ? error.errors : [error];
  const socketErrors = errors.flatMap((cause) =>
    cause instanceof Error && "code" in cause
      ? [
          {
            code: cause.code,
            address: "address" in cause ? cause.address : undefined,
            port: "port" in cause ? cause.port : undefined,
            message: cause.message,
          },
        ]
      : [],
  );
  if (socketErrors.length !== 0) {
    console.error(
      "[ocdbt-fixture-socket-error]",
      JSON.stringify({
        origin: fixtureOrigin,
        path: "path" in request ? request.path : undefined,
        socketErrors,
      }),
    );
  }
}

requestErrors.subscribe(logFixtureSocketError);
afterAll(() => {
  requestErrors.unsubscribe(logFixtureSocketError);
});
