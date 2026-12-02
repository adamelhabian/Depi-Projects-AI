// /api/automation/* routes. Owned by the automation integration; see README.md here.
// Return false when the request is not handled so the server answers 404.
export async function handle(_ctx) {
  return false;
}
