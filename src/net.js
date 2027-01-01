/** Node calls a cut-off answer just "aborted", and gives no message at all when every address of a host failed. */
export function connectionError(error, name) {
  if (error.message === 'aborted') return new Error(`${name} closed the connection before its answer was complete.`);
  return error.message ? error : new Error(`Could not connect to ${name} (${error.code || 'no reason given'}).`);
}
