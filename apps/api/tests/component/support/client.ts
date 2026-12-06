// A small HTTP client with a cookie jar, the way a browser holds the session.

export type ApiResponse = {
  status: number
  headers: Headers
  // The parsed JSON body, or undefined when there was none.
  body: unknown
  text: string
}

export class Client {
  private readonly cookies = new Map<string, string>()

  constructor(readonly baseUrl: string) {}

  cookie(name: string): string | undefined {
    return this.cookies.get(name)
  }

  async request(
    method: string,
    path: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<ApiResponse> {
    const cookie = [...this.cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ")
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(options.body !== undefined && {
          "content-type": "application/json",
        }),
        ...(cookie !== "" && { cookie }),
        ...options.headers,
      },
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    })

    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? ""
      const separator = pair.indexOf("=")
      const name = pair.slice(0, separator)
      const value = pair.slice(separator + 1)
      if (value === "" || /max-age=0/i.test(line)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }

    const text = await response.text()
    let body: unknown
    try {
      body = text === "" ? undefined : JSON.parse(text)
    } catch {
      body = undefined
    }
    return { status: response.status, headers: response.headers, body, text }
  }

  get(path: string, headers?: Record<string, string>): Promise<ApiResponse> {
    return this.request("GET", path, headers ? { headers } : {})
  }
  post(
    path: string,
    body?: unknown,
    headers?: Record<string, string>
  ): Promise<ApiResponse> {
    return this.request("POST", path, {
      ...(body !== undefined && { body }),
      ...(headers && { headers }),
    })
  }
  patch(path: string, body?: unknown): Promise<ApiResponse> {
    return this.request("PATCH", path, body === undefined ? {} : { body })
  }
  delete(path: string): Promise<ApiResponse> {
    return this.request("DELETE", path)
  }
}
