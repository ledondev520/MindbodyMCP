export type RefusedStatus = 401 | 403;

export const isRefusedStatus = (status: number | undefined): status is RefusedStatus => status === 401 || status === 403;

export class RefusedRequestError extends Error {
  constructor(
    message: string,
    readonly status: RefusedStatus
  ) {
    super(message);
  }
}
