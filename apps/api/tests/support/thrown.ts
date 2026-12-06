// The error a call throws, for assertions on its code and status.
export function thrown(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return error
  }
  throw new Error("Expected the call to throw, but it returned")
}

export async function rejection(
  call: () => Promise<unknown>
): Promise<unknown> {
  try {
    await call()
  } catch (error) {
    return error
  }
  throw new Error("Expected the call to reject, but it resolved")
}

// A promise settled by hand, to hold work "in flight" while a test acts.
export type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}
