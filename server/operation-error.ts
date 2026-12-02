export function operationError<Code extends string>(
  code: Code,
  message: string,
): { error: { code: Code; message: string } };
export function operationError<Code extends string, Details extends object>(
  code: Code,
  message: string,
  details: Details,
): { error: Details & { code: Code; message: string } };
export function operationError(code: string, message: string, details?: object) {
  return { error: { ...details, code, message } };
}
