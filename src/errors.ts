/** An HTTP error from the server. `data` is the server's `data` payload. */
export class ClientResponseError extends Error {
  readonly status: number
  readonly data: unknown

  constructor(status: number, message: string, data: unknown = {}) {
    super(message)
    this.name = 'ClientResponseError'
    this.status = status
    this.data = data
  }
}
