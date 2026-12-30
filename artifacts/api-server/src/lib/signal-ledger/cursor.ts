import {
  SignalHistoryCursorPayloadContract,
  type SignalHistoryCursorPayloadContract as SignalHistoryCursor,
} from "@workspace/api-zod";

export class InvalidSignalHistoryCursorError extends Error {
  constructor() {
    super("Signal history cursor is invalid.");
    this.name = "InvalidSignalHistoryCursorError";
  }
}

export function decodeSignalHistoryCursor(token: string): SignalHistoryCursor {
  if (token.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new InvalidSignalHistoryCursorError();
  }
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new Error("non-canonical");
    return SignalHistoryCursorPayloadContract.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    throw new InvalidSignalHistoryCursorError();
  }
}

export function encodeSignalHistoryCursor(value: SignalHistoryCursor): string {
  try {
    const cursor = SignalHistoryCursorPayloadContract.parse(value);
    return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
  } catch {
    throw new InvalidSignalHistoryCursorError();
  }
}
