export async function processingCheckpoint<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeoutMs = 20000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await read()
    if (matches(value)) return value
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('synthetic_processing_checkpoint_timeout')
}
