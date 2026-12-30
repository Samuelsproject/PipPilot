import {
  SignalOutcomeCursorPayloadContract,
  type SignalOutcomeCursorPayloadContract as SignalOutcomeCursor,
} from "@workspace/api-zod";

export class InvalidSignalOutcomeCursorError extends Error {
  constructor() {
    super("Signal outcome cursor is invalid.");
    this.name = "InvalidSignalOutcomeCursorError";
  }
}

export function decodeSignalOutcomeCursor(token: string, signalId: string): SignalOutcomeCursor {
  if (token.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new InvalidSignalOutcomeCursorError();
  }
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new Error("non-canonical");
    const cursor = SignalOutcomeCursorPayloadContract.parse(JSON.parse(bytes.toString("utf8")));
    if (cursor.signal_id !== signalId) throw new Error("wrong signal");
    return cursor;
  } catch {
    throw new InvalidSignalOutcomeCursorError();
  }
}

export function encodeSignalOutcomeCursor(value: SignalOutcomeCursor): string {
  try {
    return Buffer.from(
      JSON.stringify(SignalOutcomeCursorPayloadContract.parse(value)),
      "utf8",
    ).toString("base64url");
  } catch {
    throw new InvalidSignalOutcomeCursorError();
  }
}
