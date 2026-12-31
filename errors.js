// an error that carries the HTTP status the /api routes answer with
export const fail = (status, message) => Object.assign(new Error(message), { status });
