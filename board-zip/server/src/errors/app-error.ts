export type ErrorCode =
  | "INVALID_REQUEST"
  | "INVALID_BOARD_URL"
  | "UNSUPPORTED_BOARD_URL"
  | "BOARD_NOT_FOUND"
  | "BOARD_UNAVAILABLE"
  | "EMPTY_BOARD"
  | "EXTRACTION_UNAVAILABLE"
  | "AUTH_FAILED"
  | "RATE_LIMITED"
  | "SELECTION_NOT_FOUND"
  | "SELECTION_EXPIRED"
  | "UNKNOWN_PIN_IDS"
  | "MAX_SELECTED_PINS_EXCEEDED"
  | "MEDIA_DOWNLOAD_FAILED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "FILE_TOO_LARGE"
  | "MAX_TOTAL_SIZE_EXCEEDED"
  | "DOWNLOAD_TIMEOUT"
  | "INVALID_MEDIA_HOST"
  | "ZIP_GENERATION_FAILED"
  | "NOT_FOUND"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  /** Whether it is safe to show `message` to the client. */
  readonly expose: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    httpStatus: number,
    options: { expose?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.expose = options.expose ?? true;
  }
}

export const errors = {
  invalidRequest: (message = "The request body is invalid.") =>
    new AppError("INVALID_REQUEST", message, 400),

  invalidBoardUrl: (message = "The provided Pinterest board URL is invalid.") =>
    new AppError("INVALID_BOARD_URL", message, 400),

  unsupportedBoardUrl: (message = "The provided URL is not a supported Pinterest board URL.") =>
    new AppError("UNSUPPORTED_BOARD_URL", message, 400),

  boardNotFound: (message = "The requested board could not be found or is not publicly accessible.") =>
    new AppError("BOARD_NOT_FOUND", message, 404),

  boardUnavailable: (message = "The requested board could not be accessed.") =>
    new AppError("BOARD_UNAVAILABLE", message, 502),

  emptyBoard: (message = "The board contains no accessible pins.") =>
    new AppError("EMPTY_BOARD", message, 404),

  extractionUnavailable: (message = "The extraction provider is currently unavailable.") =>
    new AppError("EXTRACTION_UNAVAILABLE", message, 503),

  authFailed: (message = "The configured Pinterest API credentials were rejected.") =>
    new AppError("AUTH_FAILED", message, 502),

  rateLimited: (message = "Too many requests. Please try again later.") =>
    new AppError("RATE_LIMITED", message, 429),

  selectionNotFound: (message = "The selection does not exist.") =>
    new AppError("SELECTION_NOT_FOUND", message, 404),

  selectionExpired: (message = "The selection has expired. Please extract the board again.") =>
    new AppError("SELECTION_EXPIRED", message, 410),

  unknownPinIds: (message = "One or more pin IDs do not belong to this selection.") =>
    new AppError("UNKNOWN_PIN_IDS", message, 400),

  maxSelectedPinsExceeded: (message = "Too many pins selected.") =>
    new AppError("MAX_SELECTED_PINS_EXCEEDED", message, 400),

  mediaDownloadFailed: (message = "One or more media files could not be downloaded.") =>
    new AppError("MEDIA_DOWNLOAD_FAILED", message, 502),

  unsupportedMediaType: (message = "An unsupported media type was encountered.") =>
    new AppError("UNSUPPORTED_MEDIA_TYPE", message, 415),

  fileTooLarge: (message = "A media file exceeds the size limit.") =>
    new AppError("FILE_TOO_LARGE", message, 413),

  maxTotalSizeExceeded: (message = "The total download size limit was exceeded.") =>
    new AppError("MAX_TOTAL_SIZE_EXCEEDED", message, 413),

  downloadTimeout: (message = "A media download timed out.") =>
    new AppError("DOWNLOAD_TIMEOUT", message, 504),

  invalidMediaHost: (message = "A media URL points to a disallowed host.") =>
    new AppError("INVALID_MEDIA_HOST", message, 400),

  zipGenerationFailed: (message = "The ZIP archive could not be generated.") =>
    new AppError("ZIP_GENERATION_FAILED", message, 500),

  notFound: (message = "The requested resource was not found.") =>
    new AppError("NOT_FOUND", message, 404),

  internal: (message = "An unexpected error occurred.", cause?: unknown) =>
    new AppError("INTERNAL_ERROR", message, 500, { expose: false, cause }),
};
